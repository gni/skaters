"""Versioned authenticated encryption for server-held secrets."""

from base64 import b64decode, urlsafe_b64encode
from binascii import Error as Base64Error
from secrets import token_bytes
from time import time

from cryptography.exceptions import InvalidTag
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


_PREFIX = b"a2."
_NONCE_BYTES = 12
_TIMESTAMP_BYTES = 8
_TAG_BYTES = 16
_CLOCK_SKEW_SECONDS = 60


class Aes256Cipher:
    """AES-256-GCM with authenticated timestamps and optional legacy reads."""

    def __init__(self, key: bytes, *, context: bytes, allow_legacy: bool = False) -> None:
        if len(key) != 32 or not context:
            raise ValueError("Encryption requires a 32-byte key and a nonempty context")
        self._aad = b"skaters:aead:v2:" + context + b"\x00"
        derived_key = HKDF(
            algorithm=hashes.SHA256(),
            length=32,
            salt=None,
            info=self._aad,
        ).derive(key)
        self._cipher = AESGCM(derived_key)
        self._legacy = Fernet(urlsafe_b64encode(key)) if allow_legacy else None

    def encrypt(self, data: bytes) -> bytes:
        return self.encrypt_at_time(data, current_time=int(time()))

    def encrypt_at_time(self, data: bytes, current_time: int) -> bytes:
        timestamp = current_time.to_bytes(_TIMESTAMP_BYTES, "big")
        nonce = token_bytes(_NONCE_BYTES)
        ciphertext = self._cipher.encrypt(nonce, data, self._aad + timestamp)
        return _PREFIX + urlsafe_b64encode(timestamp + nonce + ciphertext)

    def decrypt_legacy(self, token: bytes, ttl: int | None = None) -> bytes:
        if self._legacy is None or token.startswith(_PREFIX):
            raise InvalidToken()
        return self._legacy.decrypt(token, ttl=ttl)

    def decrypt(self, token: bytes, ttl: int | None = None) -> bytes:
        if not token.startswith(_PREFIX):
            return self.decrypt_legacy(token, ttl=ttl)
        try:
            encoded = token[len(_PREFIX):]
            payload = b64decode(encoded, altchars=b"-_", validate=True)
            if urlsafe_b64encode(payload) != encoded:
                raise InvalidToken()
        except (Base64Error, ValueError):
            raise InvalidToken() from None
        offset = _TIMESTAMP_BYTES + _NONCE_BYTES
        if len(payload) < offset + _TAG_BYTES:
            raise InvalidToken()
        timestamp = payload[:_TIMESTAMP_BYTES]
        nonce = payload[_TIMESTAMP_BYTES:offset]
        try:
            plaintext = self._cipher.decrypt(nonce, payload[offset:], self._aad + timestamp)
        except InvalidTag:
            raise InvalidToken() from None
        if ttl is not None:
            issued = int.from_bytes(timestamp, "big")
            now = int(time())
            if issued + ttl < now or issued > now + _CLOCK_SKEW_SECONDS:
                raise InvalidToken()
        return plaintext
