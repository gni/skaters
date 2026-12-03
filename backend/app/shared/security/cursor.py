import base64
import binascii
import hashlib
import hmac
import json
import re

_TOKEN = re.compile(r"[A-Za-z0-9_-]{1,342}\.[A-Za-z0-9_-]{43}", re.ASCII)
Scalar = str | int | bool | None


class InvalidCursor(ValueError):
    pass


def _encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    data = base64.b64decode(
        value + "=" * (-len(value) % 4), altchars=b"-_", validate=True
    )
    if _encode(data) != value:
        raise InvalidCursor()
    return data


def _signature(
    key: bytes, owner_id: int, scope: str, filters: tuple[Scalar, ...], payload: str
) -> str:
    context = json.dumps([owner_id, scope, filters], separators=(",", ":")).encode(
        "ascii"
    )
    message = (
        b"skaters:private-cursor:v1\x00" + context + b"\x00" + payload.encode("ascii")
    )
    return _encode(hmac.digest(key, message, hashlib.sha256))


def sign_cursor(
    key: bytes,
    owner_id: int,
    scope: str,
    filters: tuple[Scalar, ...],
    position: tuple[Scalar, ...],
) -> str:
    raw = json.dumps(position, separators=(",", ":")).encode("ascii")
    if len(raw) > 256:
        raise ValueError("Cursor position is too large")
    payload = _encode(raw)
    return payload + "." + _signature(key, owner_id, scope, filters, payload)


def read_cursor(
    token: str,
    key: bytes,
    owner_id: int,
    scope: str,
    filters: tuple[Scalar, ...],
) -> list[Scalar]:
    if len(token) > 386 or not _TOKEN.fullmatch(token):
        raise InvalidCursor()
    payload, tag = token.split(".", 1)
    if not hmac.compare_digest(tag, _signature(key, owner_id, scope, filters, payload)):
        raise InvalidCursor()
    try:
        position = json.loads(_decode(payload))
    except (ValueError, binascii.Error, RecursionError):
        raise InvalidCursor() from None
    if not isinstance(position, list) or any(
        type(value) not in (str, int, bool, type(None)) for value in position
    ):
        raise InvalidCursor()
    return position
