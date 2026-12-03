import logging
from asyncio import timeout
from re import fullmatch
from time import monotonic
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.middleware import SlowAPIMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import settings
from app.shared.http.wire_limits import LimitWireEnvelope
from app.shared.logging import request_id_context

SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
MAX_REQUEST_BODY_BYTES = 512 * 1024
REQUEST_BODY_TIMEOUT_SECONDS = 15


class LimitWriteBody:
    """Bound write bodies before FastAPI parses them, including chunked requests."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        lengths = [
            value
            for name, value in scope.get("headers", ())
            if name.lower() == b"content-length"
        ]
        if lengths:
            if len(lengths) != 1 or not lengths[0].isdigit():
                response = JSONResponse(
                    {"detail": "Invalid Content-Length"}, status_code=400
                )
                await response(scope, receive, send)
                return
            declared = lengths[0].lstrip(b"0")
            limit = str(MAX_REQUEST_BODY_BYTES).encode("ascii")
            if len(declared) > len(limit) or (
                len(declared) == len(limit) and declared > limit
            ):
                response = JSONResponse(
                    {"detail": "Request body too large"}, status_code=413
                )
                await response(scope, receive, send)
                return

        body = bytearray()
        try:
            async with timeout(REQUEST_BODY_TIMEOUT_SECONDS):
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    chunk = message.get("body", b"")
                    if len(body) + len(chunk) > MAX_REQUEST_BODY_BYTES:
                        response = JSONResponse(
                            {"detail": "Request body too large"}, status_code=413
                        )
                        await response(scope, receive, send)
                        return
                    body.extend(chunk)
                    if not message.get("more_body", False):
                        break
        except TimeoutError:
            response = JSONResponse(
                {"detail": "Request body timed out"}, status_code=408
            )
            await response(scope, receive, send)
            return

        buffered_body: bytes | None = bytes(body)
        del body

        async def replay_body() -> Message:
            nonlocal buffered_body
            if buffered_body is None:
                return await receive()
            data, buffered_body = buffered_body, None
            return {"type": "http.request", "body": data, "more_body": False}

        await self.app(scope, replay_body, send)


_PROBE_PATHS = frozenset(
    {"/.env", "/.git/config", "/wp-login.php", "/actuator/env", "/phpinfo.php"}
)
_next_probe_log = float("-inf")


async def add_request_id(request: Request, call_next):
    request.state.request_id = uuid4().hex
    token = request_id_context.set(request.state.request_id)
    try:
        response = await _process_request(request, call_next)
        if request.scope["path"] != "/security/client-error":
            logging.getLogger(__name__).info("request_completed status=%d", response.status_code)
        return response
    finally:
        request_id_context.reset(token)


async def _process_request(request: Request, call_next):
    global _next_probe_log
    if request.scope["path"] in _PROBE_PATHS:
        now = monotonic()
        if now >= _next_probe_log:
            _next_probe_log = now + 30
            logging.getLogger(__name__).warning(
                "security_event=scanner_probe request_id=%s", request.state.request_id
            )
        response = JSONResponse(
            status_code=404,
            content={"detail": "Not Found"},
            headers={"Cache-Control": "no-store"},
        )
    elif (
        "x-http-method-override" in request.headers
        or "x-method-override" in request.headers
    ):
        response = JSONResponse(
            status_code=400,
            content={"detail": "Method override is not supported"},
            headers={"Cache-Control": "no-store"},
        )
    else:
        response = await call_next(request)
    response.headers["X-Request-ID"] = request.state.request_id
    return response


async def protect_browser_requests(request: Request, call_next):
    if request.method not in SAFE_METHODS:
        origin = request.headers.get("origin")
        if not (
            request.method == "POST" and request.scope["path"] == "/security/csp-report"
        ) and (
            request.headers.get("x-skater-action") != "1"
            or request.headers.getlist("origin") != [origin]
            or origin not in settings.cors_origins
            or request.headers.get("sec-fetch-site") == "cross-site"
        ):
            return JSONResponse(
                status_code=403,
                content={"detail": "Request not permitted"},
                headers={"Cache-Control": "no-store"},
            )
    response = await call_next(request)
    # Only the explicitly public, account-independent park detail response may
    # be cached. Keep the default no-store policy for every other endpoint.
    public_park_detail = (
        request.method == 'GET'
        and (
            fullmatch(r'/skateparks/[1-9][0-9]{0,9}', request.scope['path']) is not None
            or request.scope['path'] == '/skateparks/clusters'
        )
        and response.status_code == 200
        and response.headers.get('Cache-Control') == 'public, max-age=60'
        and 'set-cookie' not in response.headers
    )
    if not public_park_detail:
        response.headers['Cache-Control'] = 'no-store'
    return response


def install_middleware(app: FastAPI) -> None:
    app.add_middleware(LimitWriteBody)
    app.add_middleware(SlowAPIMiddleware)
    app.middleware("http")(protect_browser_requests)
    app.middleware("http")(add_request_id)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Accept", "Content-Type", "X-Skater-Action", "X-Skater-Session",
            "X-Skater-Share-Revision",
        ],
        expose_headers=["X-Skaters-Next-After", "X-Skaters-Next-Before", "X-Request-ID"],
    )
    trusted_hosts = {"127.0.0.1"}
    for origin in settings.cors_origins:
        hostname = urlsplit(origin).hostname
        if hostname:
            trusted_hosts.add(hostname)
    app.add_middleware(
        TrustedHostMiddleware, allowed_hosts=sorted(trusted_hosts), www_redirect=False
    )
    app.add_middleware(LimitWireEnvelope)
