"""Optional anonymous distribution of operator-published regional maps.

This application is separate from the authenticated API. Its trusted package
root must be read-only to the service process. Publication is an operator task.
"""

from hashlib import sha256
import os
from pathlib import Path
import stat
from threading import BoundedSemaphore
from typing import BinaryIO, Iterator

from anyio import fail_after
from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from .offline_map_catalog import (
    Catalog, InvalidCatalog, MAX_CATALOG_BYTES, Package,
    parse_catalog, parse_version, valid_region_id,
)

from .offline_park_dataset import validate_package_parks

CHUNK_BYTES = 64 * 1024
MAX_TRANSFERS = 4
MAX_CATALOG_READS = 2
MAX_STREAM_SECONDS = 360
_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}


def _empty(status: int) -> Response:
    return Response(status_code=status, headers=_HEADERS)


def _open_regular(root: Path, parts: tuple[str, ...]) -> BinaryIO:
    """Use descriptor-relative lookup; never follow links below the trusted root."""
    if not parts or any(part in ("", ".", "..") or "/" in part or "\\" in part for part in parts):
        raise OSError("Invalid package path")
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    directory = os.open(root, directory_flags)
    try:
        for part in parts[:-1]:
            child = os.open(part, directory_flags, dir_fd=directory)
            os.close(directory)
            directory = child
        descriptor = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        try:
            if not stat.S_ISREG(os.fstat(descriptor).st_mode):
                raise OSError("Not a regular package file")
            return os.fdopen(descriptor, "rb")
        except BaseException:
            os.close(descriptor)
            raise
    finally:
        os.close(directory)


def _read_catalog(root: Path) -> Catalog:
    with _open_regular(root, ("catalog.json",)) as source:
        size = os.fstat(source.fileno()).st_size
        if not 1 <= size <= MAX_CATALOG_BYTES:
            raise InvalidCatalog("Invalid catalog size")
        body = source.read(MAX_CATALOG_BYTES + 1)
        if len(body) != size:
            raise InvalidCatalog("Catalog changed during reading")
    return parse_catalog(body)


def _package_chunks(root: Path, package: Package) -> Iterator[bytes]:
    with _open_regular(root, package.file_parts) as source:
        if os.fstat(source.fileno()).st_size != package.size_bytes:
            raise OSError("Package size does not match catalog")
        remaining = package.size_bytes
        while remaining:
            chunk = source.read(min(CHUNK_BYTES, remaining))
            if not chunk:
                raise OSError("Package ended prematurely")
            remaining -= len(chunk)
            yield chunk


def verify_distribution(package_root: Path) -> Catalog:
    """Operator-side verification before publication; potentially expensive.

    This checks the published byte identity and optional skatepark dataset,
    not the complete MBTiles tile schema.
    The publication directory must remain immutable throughout verification.
    """
    root = Path(package_root)
    if not root.is_absolute():
        raise ValueError("An absolute offline map root is required")
    catalog = _read_catalog(root)
    for package in catalog.packages:
        for suffix in ("-wal", "-shm", "-journal"):
            parts = (*package.file_parts[:-1], package.file_parts[-1] + suffix)
            try:
                sidecar = _open_regular(root, parts)
            except FileNotFoundError:
                continue
            with sidecar:
                raise InvalidCatalog("SQLite package has a sidecar")
        digest = sha256()
        received = 0
        chunks = _package_chunks(root, package)
        try:
            for chunk in chunks:
                if received == 0 and (len(chunk) < 100 or chunk[:16] != b"SQLite format 3\x00" or chunk[18:20] != b"\x01\x01"):
                    raise InvalidCatalog("Package is not a standalone SQLite database")
                digest.update(chunk)
                received += len(chunk)
        finally:
            chunks.close()
        if received != package.size_bytes or digest.hexdigest() != package.sha256:
            raise InvalidCatalog("Published package identity mismatch")
        validate_package_parks(root.joinpath(*package.file_parts), package)
    if _read_catalog(root).body != catalog.body:
        raise InvalidCatalog("Catalog changed during verification")
    return catalog


class _PackageResponse(Response):
    """Own the transfer slot and file iterator for the entire ASGI response."""

    def __init__(self, root: Path, package: Package, slots: BoundedSemaphore) -> None:
        super().__init__(status_code=200)
        self._root = root
        self._package = package
        self._slots = slots

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if not self._slots.acquire(blocking=False):
            await _empty(429)(scope, receive, send)
            return
        chunks = _package_chunks(self._root, self._package)
        try:
            # Open and validate the file before sending successful HTTP headers.
            try:
                first = await run_in_threadpool(next, chunks, None)
            except OSError:
                await _empty(503)(scope, receive, send)
                return
            if first is None:
                await _empty(503)(scope, receive, send)
                return

            def body() -> Iterator[bytes]:
                yield first
                yield from chunks

            response = StreamingResponse(
                body(),
                media_type="application/octet-stream",
                headers={
                    **_HEADERS,
                    "Content-Length": str(self._package.size_bytes),
                    "Accept-Ranges": "none",
                },
            )
            # Mid-stream storage failures terminate the response. Never send a
            # replacement error payload inside an MBTiles byte stream.
            # Bound streaming and downstream backpressure. Once headers have
            # been sent, a timeout terminates the incomplete response.
            with fail_after(MAX_STREAM_SECONDS):
                await response(scope, receive, send)
        finally:
            try:
                chunks.close()
            finally:
                self._slots.release()


def create_offline_map_app(package_root: Path) -> FastAPI:
    """Create the optional distribution application on a POSIX host.

    No package data is accessed at import time. The root is supplied by trusted
    application configuration, never by HTTP callers.
    """
    root = Path(package_root)
    if not root.is_absolute():
        raise ValueError("An absolute offline map root is required")
    if os.name != "posix" or os.open not in os.supports_dir_fd or not all(hasattr(os, name) for name in ("O_NOFOLLOW", "O_DIRECTORY")):
        raise RuntimeError("Secure offline map file lookup unavailable")

    app = FastAPI(title="Skaters regional maps", docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False)
    catalog_slots = BoundedSemaphore(MAX_CATALOG_READS)
    transfer_slots = BoundedSemaphore(MAX_TRANSFERS)

    def catalog_snapshot() -> Catalog | Response:
        if not catalog_slots.acquire(blocking=False):
            return _empty(429)
        try:
            return _read_catalog(root)
        except (OSError, InvalidCatalog):
            return _empty(503)
        finally:
            catalog_slots.release()

    @app.get("/maps/offline/catalog.json", include_in_schema=False)
    def get_catalog(request: Request) -> Response:
        if request.scope.get("query_string") or "range" in request.headers:
            return _empty(400)
        catalog = catalog_snapshot()
        if isinstance(catalog, Response):
            return catalog
        return Response(catalog.body, media_type="application/json", headers=_HEADERS)

    @app.get("/maps/offline/packages/{region_id}/{version}.mbtiles", include_in_schema=False)
    def get_package(request: Request, region_id: str, version: str) -> Response:
        if request.scope.get("query_string") or "range" in request.headers:
            return _empty(400)
        if not valid_region_id(region_id):
            return _empty(404)
        try:
            package_version = parse_version(version)
        except InvalidCatalog:
            return _empty(404)
        catalog = catalog_snapshot()
        if isinstance(catalog, Response):
            return catalog
        package = catalog.find(region_id, package_version)
        if package is None:
            return _empty(404)
        return _PackageResponse(root, package, transfer_slots)

    return app
