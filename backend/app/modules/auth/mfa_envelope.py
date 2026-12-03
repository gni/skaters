from cryptography.fernet import Fernet, InvalidToken

_VERSION = b"v1"
_MAX_ENROLLMENT_BYTES = 2048


def seal(plaintext: bytes, wrapping_key: Fernet) -> str:
    data_key = Fernet.generate_key()
    payload = Fernet(data_key).encrypt(plaintext)
    return _pack(wrapping_key, data_key, payload)


def _pack(wrapping_key: Fernet, data_key: bytes, payload: bytes) -> str:
    return b":".join((_VERSION, wrapping_key.encrypt(data_key), payload)).decode(
        "ascii"
    )


def _open(
    token: bytes, wrapping_key: Fernet
) -> tuple[bytes, tuple[bytes, bytes] | None]:
    if b":" not in token:
        return wrapping_key.decrypt(token), None
    fields = token.split(b":", 3)
    if len(fields) != 3 or fields[0] != _VERSION:
        raise InvalidToken()
    _, wrapped_key, payload = fields
    data_key = wrapping_key.decrypt(wrapped_key)
    try:
        cipher = Fernet(data_key)
    except ValueError:
        raise InvalidToken() from None
    return cipher.decrypt(payload), (data_key, payload)


def open_enrollment(
    encrypted: str,
    current: Fernet,
    previous: Fernet | None = None,
) -> tuple[bytes, str | None]:
    if len(encrypted) > _MAX_ENROLLMENT_BYTES or not encrypted.isascii():
        raise InvalidToken()
    token = encrypted.encode("ascii")
    try:
        plaintext, envelope = _open(token, current)
    except InvalidToken:
        if previous is None:
            raise
        plaintext, envelope = _open(token, previous)
        if envelope is not None:
            return plaintext, _pack(current, *envelope)
    else:
        if envelope is not None:
            return plaintext, None
    return plaintext, seal(plaintext, current)
