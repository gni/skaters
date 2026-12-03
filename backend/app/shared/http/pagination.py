from fastapi import HTTPException

from app.config import settings
from app.shared.security.cursor import InvalidCursor, Scalar, read_cursor, sign_cursor


def _key() -> bytes:
    secret = settings.secret_key
    return (secret if isinstance(secret, str) else secret.get_secret_value()).encode(
        "utf-8"
    )


def invalid_page_cursor() -> HTTPException:
    return HTTPException(
        status_code=400, detail="Invalid cursor. Reload the list to start again."
    )


def encode_page_cursor(
    user_id: int,
    scope: str,
    filters: tuple[Scalar, ...],
    position: tuple[Scalar, ...],
) -> str:
    return sign_cursor(_key(), user_id, scope, filters, position)


def decode_page_cursor(
    token: str,
    user_id: int,
    scope: str,
    filters: tuple[Scalar, ...],
) -> list[Scalar]:
    try:
        return read_cursor(token, _key(), user_id, scope, filters)
    except InvalidCursor:
        raise invalid_page_cursor() from None


def decode_page_id(
    token: str | None, user_id: int, scope: str, filters: tuple[Scalar, ...]
) -> int | None:
    if token is None:
        return None
    position = decode_page_cursor(token, user_id, scope, filters)
    if (
        len(position) != 1
        or type(position[0]) is not int
        or not 0 < position[0] <= 2**63 - 1
    ):
        raise invalid_page_cursor()
    return position[0]
