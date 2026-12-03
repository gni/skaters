from secrets import token_bytes

from cryptography.fernet import Fernet, InvalidToken

from app.shared.security.aead import Aes256Cipher


_VERSION = b"v2"
_LEGACY_VERSION = b"v1"
_MAX_ENROLLMENT_BYTES = 2048


def _data_cipher(key: bytes) -> Aes256Cipher:
    return Aes256Cipher(key, context=b"admin-mfa-payload")


def seal(plaintext: bytes, wrapping_key: Aes256Cipher) -> str:
    data_key = token_bytes(32)
    payload = _data_cipher(data_key).encrypt(plaintext)
    return _pack(wrapping_key, data_key, payload)


def _pack(wrapping_key: Aes256Cipher, data_key: bytes, payload: bytes) -> str:
    return b":".join((_VERSION, wrapping_key.encrypt(data_key), payload)).decode("ascii")


def _open(
    token: bytes, wrapping_key: Aes256Cipher
) -> tuple[bytes, tuple[bytes, bytes] | None]:
    if b":" not in token:
        return wrapping_key.decrypt_legacy(token), None
    fields = token.split(b":", 3)
    if len(fields) != 3:
        raise InvalidToken()
    version, wrapped_key, payload = fields
    if version == _LEGACY_VERSION:
        data_key = wrapping_key.decrypt_legacy(wrapped_key)
        try:
            cipher = Fernet(data_key)
        except ValueError:
            raise InvalidToken() from None
        return cipher.decrypt(payload), None
    if version != _VERSION or not wrapped_key.startswith(b"a2."):
        raise InvalidToken()
    data_key = wrapping_key.decrypt(wrapped_key)
    if len(data_key) != 32:
        raise InvalidToken()
    return _data_cipher(data_key).decrypt(payload), (data_key, payload)


def open_enrollment(
    encrypted: str,
    current: Aes256Cipher,
    previous: Aes256Cipher | None = None,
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
