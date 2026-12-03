"""Shared encryption for durable email delivery payloads."""

from functools import lru_cache

from app.config import email_queue_key
from app.shared.security.aead import Aes256Cipher


@lru_cache(maxsize=1)
def delivery_cipher() -> Aes256Cipher:
    key = email_queue_key()
    return Aes256Cipher(bytes.fromhex(key), context=b"email-delivery", allow_legacy=True)
