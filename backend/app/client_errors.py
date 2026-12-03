"""Bounded first-party diagnostics; never deserialize or log arbitrary client text."""

import logging
from threading import Lock
from time import monotonic

from fastapi import APIRouter, Request, Response
from starlette.requests import ClientDisconnect

router = APIRouter()
_log = logging.getLogger(__name__)
_lock = Lock()
_window_end = 0.0
_accepted = 0
_MAX_BODY = 128
_EVENTS = {
    b'{"event":"render_caught"}': "render_caught",
    b'{"event":"render_uncaught"}': "render_uncaught",
    b'{"event":"render_recoverable"}': "render_recoverable",
    b'{"event":"route_error"}': "route_error",
    b'{"event":"chunk_failure"}': "chunk_failure",
}


def _admit() -> bool:
    global _window_end, _accepted
    with _lock:
        now = monotonic()
        if now >= _window_end:
            _window_end = now + 60
            _accepted = 0
        if _accepted >= 12:
            return False
        _accepted += 1
        return True


def _response(status: int) -> Response:
    headers = {"Cache-Control": "no-store"}
    if status == 429:
        headers["Retry-After"] = "60"
    return Response(status_code=status, headers=headers)


@router.post(
    "/security/client-error",
    status_code=204,
    response_class=Response,
    include_in_schema=False,
)
async def receive_client_error(request: Request) -> Response:
    # The normal browser-write origin and action-header checks still apply.
    if request.url.query:
        return _response(400)
    if request.headers.getlist("content-type") != ["application/json"]:
        return _response(415)
    if request.headers.getlist("content-encoding") not in ([], ["identity"]):
        return _response(415)
    if not _admit():
        return _response(429)
    body = bytearray()
    try:
        async for chunk in request.stream():
            if len(body) + len(chunk) > _MAX_BODY:
                return _response(413)
            body.extend(chunk)
    except ClientDisconnect:
        return _response(400)
    event = _EVENTS.get(bytes(body))
    if event is None:
        return _response(400)
    # Only a server-defined constant can reach the operational log.
    _log.info("technical_event=client_error category=%s", event)
    return _response(204)
