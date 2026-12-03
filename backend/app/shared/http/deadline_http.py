import socket
import ssl
from http.client import HTTPConnection
from pathlib import Path

from app.shared.security.internal_tls import internal_context
from queue import Empty, Queue
from threading import BoundedSemaphore, Lock, Thread, Timer
from time import monotonic
from urllib.parse import urlsplit


class _DirectConnection(HTTPConnection):
    def __init__(
        self, host: str, port: int, *, tls: bool, deadline: float, socket_timeout: float
    ):
        super().__init__(host, port, timeout=socket_timeout)
        self._tls = tls
        self._deadline = deadline
        self._guard = Lock()
        self._interrupt: socket.socket | None = None
        self._expired = False

    def connect(self) -> None:
        remaining = self._deadline - monotonic()
        if remaining <= 0:
            raise TimeoutError("Upstream deadline exceeded")
        raw = socket.create_connection(
            (self.host, self.port), timeout=min(self.timeout, remaining)
        )
        try:
            with self._guard:
                if self._expired or monotonic() >= self._deadline:
                    raise TimeoutError("Upstream deadline exceeded")
                self._interrupt = raw.dup()
            self.sock = (
                self._ssl_context().wrap_socket(raw, server_hostname=self.host)
                if self._tls
                else raw
            )
        except BaseException:
            raw.close()
            raise

    def _ssl_context(self) -> ssl.SSLContext:
        if self.host == "maps-routing" and self.port == 8002:
            return internal_context(Path("/run/skaters-map-routing-client"), server=False)
        return ssl.create_default_context()

    def interrupt(self) -> None:
        with self._guard:
            self._expired = True
            if self._interrupt is not None:
                try:
                    self._interrupt.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    def dispose(self) -> None:
        self.close()
        with self._guard:
            if self._interrupt is not None:
                self._interrupt.close()
                self._interrupt = None


def request_bytes(
    url: str,
    *,
    method: str,
    body: bytes | None,
    headers: dict[str, str],
    deadline: float,
    socket_timeout: float,
    response_limits: dict[int, int],
) -> tuple[int, bytes]:
    parts = urlsplit(url)
    if (
        parts.scheme not in ("http", "https")
        or not parts.hostname
        or parts.username is not None
        or parts.fragment
    ):
        raise ValueError("Invalid upstream URL")
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise TimeoutError("Upstream deadline exceeded")
    tls = parts.scheme == "https"
    connection = _DirectConnection(
        parts.hostname,
        parts.port or (443 if tls else 80),
        tls=tls,
        deadline=deadline,
        socket_timeout=socket_timeout,
    )
    target = parts.path or "/"
    if parts.query:
        target += "?" + parts.query
    timer = Timer(remaining, connection.interrupt)
    timer.daemon = True
    timer.start()
    try:
        connection.request(
            method, target, body=body, headers={**headers, "Connection": "close"}
        )
        with connection.getresponse() as response:
            status = response.status
            limit = response_limits.get(status)
            data = b""
            if limit is not None:
                if (
                    response.getheader("Content-Encoding", "identity").lower()
                    != "identity"
                ):
                    raise ValueError("Unsupported upstream response encoding")
                data = response.read(limit + 1)
                if len(data) > limit or response.length not in (None, 0):
                    raise ValueError("Invalid upstream response size")
        if monotonic() >= deadline:
            raise TimeoutError("Upstream deadline exceeded")
        return status, data
    finally:
        timer.cancel()
        connection.dispose()


class DeadlineRequests:
    def __init__(self, slots: int):
        self._slots = BoundedSemaphore(slots)

    def request(
        self,
        url: str,
        *,
        timeout: float,
        socket_timeout: float,
        method: str,
        body: bytes | None,
        headers: dict[str, str],
        response_limits: dict[int, int],
    ) -> tuple[int, bytes]:
        deadline = monotonic() + timeout
        if not self._slots.acquire(blocking=False):
            raise TimeoutError("Upstream request capacity exhausted")
        result: Queue[tuple[int, bytes] | BaseException] = Queue(maxsize=1)

        def run() -> None:
            try:
                result.put_nowait(
                    request_bytes(
                        url,
                        method=method,
                        body=body,
                        headers=headers,
                        deadline=deadline,
                        socket_timeout=socket_timeout,
                        response_limits=response_limits,
                    )
                )
            except BaseException as exc:  # noqa: BLE001 - propagate worker failures to the caller
                result.put_nowait(exc)
            finally:
                self._slots.release()

        try:
            Thread(target=run, daemon=True).start()
        except BaseException:
            self._slots.release()
            raise
        try:
            outcome = result.get(timeout=max(0, deadline - monotonic()))
        except Empty:
            raise TimeoutError("Upstream deadline exceeded") from None
        if monotonic() >= deadline:
            raise TimeoutError("Upstream deadline exceeded")
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome
