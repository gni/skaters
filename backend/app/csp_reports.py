import json
import logging
from threading import Lock
from time import monotonic

from fastapi import APIRouter, Request, Response
from starlette.requests import ClientDisconnect

router = APIRouter()
_MAX_BODY = 4096
_MAX_REPORTS = 8
_MEDIA_TYPES = frozenset({"application/csp-report", "application/reports+json"})
_DIRECTIVES = frozenset(
    {
        "base-uri",
        "child-src",
        "connect-src",
        "default-src",
        "font-src",
        "form-action",
        "frame-ancestors",
        "frame-src",
        "img-src",
        "manifest-src",
        "media-src",
        "object-src",
        "require-trusted-types-for",
        "script-src",
        "script-src-attr",
        "script-src-elem",
        "style-src",
        "style-src-attr",
        "style-src-elem",
        "trusted-types",
        "worker-src",
    }
)
_lock = Lock()
_window_end = 0.0
_accepted = 0
_log = logging.getLogger(__name__)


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
    "/security/csp-report",
    status_code=204,
    response_class=Response,
    include_in_schema=False,
)
async def receive_csp_report(request: Request) -> Response:
    types = request.headers.getlist("content-type")
    if (
        len(types) != 1
        or types[0].partition(";")[0].strip().lower() not in _MEDIA_TYPES
    ):
        return _response(415)
    encodings = request.headers.getlist("content-encoding")
    if encodings and (
        len(encodings) != 1 or encodings[0].strip().lower() != "identity"
    ):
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
    try:
        report = json.loads(body.decode("utf-8"))
    except (ValueError, RecursionError):
        return _response(400)
    directives = set()
    if isinstance(report, dict):
        entries = [(report.get("csp-report"), "effective-directive")]
    elif isinstance(report, list):
        entries = [
            (item.get("body"), "effectiveDirective")
            for item in report[:_MAX_REPORTS]
            if isinstance(item, dict) and item.get("type") == "csp-violation"
        ]
    else:
        return _response(400)
    for entry, key in entries:
        value = entry.get(key) if isinstance(entry, dict) else None
        if isinstance(value, str) and value in _DIRECTIVES:
            directives.add(value)
    for directive in sorted(directives):
        _log.info("security_event=csp_violation directive=%s", directive)
    return _response(204)
