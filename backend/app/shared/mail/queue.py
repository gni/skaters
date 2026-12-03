"""Encrypted Redis email queue transport shared by producers and workers."""

import json
import logging
from functools import lru_cache
from time import time

from cryptography.fernet import Fernet
from redis import Redis
from redis.exceptions import RedisError

from app.shared.mail.crypto import delivery_cipher
from app.shared.mail.smtp import VerificationDeliveryError
from app.shared.redis_client import create_redis_client
from app.shared.security.aead import Aes256Cipher

logger = logging.getLogger(__name__)

QUEUE = "skaters:email:v1"
MAX_AGE = 600
MAX_ATTEMPTS = 3

_ENQUEUE = """
if redis.call('ZCARD', KEYS[1]) >= 1000 then return 0 end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], 900)
return 1
"""


@lru_cache(maxsize=1)
def queue_resources() -> tuple[Redis, Aes256Cipher]:
    cipher = delivery_cipher()
    return create_redis_client(timeout=2, max_connections=16), cipher


def encode_email_job(
    cipher: Aes256Cipher | Fernet,
    kind: str,
    recipient: str,
    code: str,
    issued: int,
    attempts: int,
) -> bytes:
    payload = json.dumps(
        [kind, recipient, code, issued, attempts], separators=(",", ":")
    ).encode()
    return cipher.encrypt_at_time(payload, current_time=issued)


def enqueue_email(kind: str, recipient: str, code: str) -> None:
    try:
        client, cipher = queue_resources()
        now = time()
        payload = encode_email_job(cipher, kind, recipient, code, int(now), 0)
        if client.eval(_ENQUEUE, 1, QUEUE, int(now * 1000), payload) != 1:
            raise ValueError("Email queue full")
    except (RedisError, ValueError):
        logger.warning("Could not enqueue email")
        raise VerificationDeliveryError("Email delivery is unavailable") from None
