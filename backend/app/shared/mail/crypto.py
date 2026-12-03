"""Shared encryption for durable email delivery payloads."""

import base64
from functools import lru_cache

from cryptography.fernet import Fernet

from app.config import email_queue_key


@lru_cache(maxsize=1)
def delivery_cipher() -> Fernet:
    key = email_queue_key()
    return Fernet(base64.urlsafe_b64encode(bytes.fromhex(key)))
