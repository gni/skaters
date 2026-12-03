"""Bounded Redis email queue with encrypted payloads and expiring leases."""

import json
import logging
import signal
from threading import Event
from time import time

from cryptography.fernet import Fernet, InvalidToken
from redis import Redis
from redis.exceptions import RedisError
from sqlalchemy.exc import SQLAlchemyError

from app.config import email_queue_enabled, settings
from app.modules.auth.public import (
    process_reset_delivery,
    process_email_change_delivery,
    process_verification_delivery,
    reset_delivery_is_current,
    verification_delivery_is_current,
)
from app.shared.mail.port import CodeMailer
from app.shared.mail.smtp import (
    VerificationDeliveryError,
    build_verification_sender,
)
from app.shared.mail.queue import (
    MAX_AGE,
    MAX_ATTEMPTS,
    QUEUE,
    encode_email_job as _encode,
    enqueue_email as enqueue_email,
    queue_resources as _resources,
)
from app.shared.logging import configure_log_redaction
from app.shared.security.aead import Aes256Cipher

logger = logging.getLogger(__name__)
_CLAIM = """
local jobs = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 1)
if #jobs == 0 then return false end
redis.call('ZADD', KEYS[1], ARGV[2], jobs[1])
return jobs[1]
"""
_FINISH = """
local lease = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not lease or tonumber(lease) ~= tonumber(ARGV[2]) then return 0 end
if ARGV[3] ~= '' then redis.call('ZADD', KEYS[1], ARGV[4], ARGV[3]) end
return redis.call('ZREM', KEYS[1], ARGV[1])
"""


def _process_one(
    client: Redis,
    cipher: Aes256Cipher | Fernet,
    senders: dict[str, CodeMailer],
) -> bool:
    now = int(time() * 1000)
    lease = now + 120_000
    payload = client.eval(_CLAIM, 1, QUEUE, now, lease)
    if payload is None:
        return False
    replacement = b""
    due = 0
    try:
        kind, recipient, code, issued, attempts = json.loads(
            cipher.decrypt(payload, ttl=MAX_AGE)
        )
        if (
            not isinstance(kind, str)
            or kind not in senders
            or not isinstance(recipient, str)
            or not isinstance(code, str)
            or type(issued) is not int
            or type(attempts) is not int
            or not 0 <= attempts < MAX_ATTEMPTS
            or time() >= issued + MAX_AGE
        ):
            raise ValueError("Invalid email job")
    except (InvalidToken, ValueError, TypeError):
        logger.info("Discarded expired or invalid email job")
    else:
        try:
            try:
                delivery_is_current = (
                    verification_delivery_is_current
                    if kind == "verification"
                    else reset_delivery_is_current
                )
                should_send = delivery_is_current(recipient, code)
            except SQLAlchemyError:
                raise VerificationDeliveryError(
                    "Email delivery state unavailable"
                ) from None
            if should_send:
                senders[kind](recipient, code)
        except VerificationDeliveryError:
            attempts += 1
            delay = 15 * 2 ** (attempts - 1)
            if attempts < MAX_ATTEMPTS and time() + delay < issued + MAX_AGE:
                replacement = _encode(cipher, kind, recipient, code, issued, attempts)
                due = int((time() + delay) * 1000)
                logger.warning("Email delivery failed; retry scheduled")
            else:
                logger.warning("Email delivery failed; job discarded")
    client.eval(_FINISH, 1, QUEUE, payload, lease, replacement, due)
    return True


def main(stop: Event | None = None) -> None:
    from sqlalchemy.exc import SQLAlchemyError

    if not email_queue_enabled():
        raise SystemExit(
            "Set SKATERS_EMAIL_QUEUE_ENABLED=1 before starting worker-email"
        )
    try:
        client, cipher = _resources()
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    verification_sender = build_verification_sender(settings)
    reset_sender = build_verification_sender(settings, password_reset=True)
    email_change_sender = build_verification_sender(settings, email_change=True)
    if verification_sender is None or reset_sender is None or email_change_sender is None:
        client.close()
        raise SystemExit("Configure SMTP before starting worker-email")
    senders: dict[str, CodeMailer] = {"verification": verification_sender, "password_reset": reset_sender}
    if stop is None:
        stop = Event()
        for signum in (signal.SIGINT, signal.SIGTERM):
            signal.signal(signum, lambda *_: stop.set())
    logger.info("Email worker started")
    try:
        while not stop.is_set():
            reset_work = verification_work = email_change_work = redis_work = failed = False
            try:
                reset_work = process_reset_delivery(reset_sender)
            except SQLAlchemyError:
                logger.warning(
                    "Password reset delivery database temporarily unavailable"
                )
                failed = True
            if stop.is_set():
                break
            try:
                verification_work = process_verification_delivery(verification_sender)
            except SQLAlchemyError:
                logger.warning("Verification delivery database temporarily unavailable")
                failed = True
            try:
                email_change_work = process_email_change_delivery(email_change_sender)
            except SQLAlchemyError:
                logger.warning('Email change delivery database temporarily unavailable')
                failed = True
            try:
                redis_work = _process_one(client, cipher, senders)
            except RedisError:
                logger.warning("Redis email queue temporarily unavailable")
                failed = True
            if not (reset_work or verification_work or email_change_work or redis_work):
                stop.wait(5 if failed else 1)
    finally:
        client.close()


if __name__ == "__main__":
    configure_log_redaction(level=logging.INFO)
    main()
