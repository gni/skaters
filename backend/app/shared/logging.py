"""Structured application logs with credential redaction and request correlation."""

import json
import logging
import re
from contextvars import ContextVar
from copy import copy
from datetime import UTC, datetime

request_id_context: ContextVar[str | None] = ContextVar("request_id", default=None)

_CREDENTIAL = re.compile(
    r"(?i)\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+|__Host-[^=\s;]+=[^\s;,\x22\x27]+"
)
_COOKIE = re.compile(r"(?im)\b(?:set-cookie|cookie)[\"']?[ \t]*:[^\r\n]*")


class RedactingFormatter(logging.Formatter):
    def __init__(self, inner: logging.Formatter | None):
        super().__init__()
        self.inner = inner or logging.Formatter()

    def format(self, record: logging.LogRecord) -> str:
        safe = copy(record)
        if safe.name == "uvicorn.access":
            # Never include a raw URL, query string or client address.
            args = safe.args
            if isinstance(args, tuple) and len(args) == 5:
                _client, method, _target, version, status = args
                safe.args = ("[REDACTED]", method, "[REDACTED]", version, status)
            else:
                safe.msg = "HTTP access"
                safe.args = ()
        message = _COOKIE.sub("Cookie: [REDACTED]", self.inner.format(safe))
        message = _CREDENTIAL.sub("[REDACTED]", message)
        return json.dumps({
            "timestamp": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "request_id": request_id_context.get(),
            "message": message,
        }, ensure_ascii=True, separators=(",", ":"))


def configure_log_redaction(*, level: int = logging.INFO) -> None:
    logging.basicConfig(level=level)
    for name in ("", "uvicorn", "uvicorn.error", "uvicorn.access"):
        for handler in logging.getLogger(name).handlers:
            if not isinstance(handler.formatter, RedactingFormatter):
                handler.setFormatter(RedactingFormatter(handler.formatter))
