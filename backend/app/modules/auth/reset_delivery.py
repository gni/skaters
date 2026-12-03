"""Transactional password-reset delivery on the challenge row."""

import logging
from datetime import UTC, datetime, timedelta

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select

from app.shared.mail.crypto import delivery_cipher
from app.integrations.challenge_authorization import challenge_delivery_authorized
from app.modules.auth.models import PasswordResetChallenge
from app.modules.auth.password_reset import _digest
from app.shared.mail.smtp import VerificationDeliveryError
from app.shared.db.unit_of_work import Transaction as UnitOfWork
from app.shared.security.aead import Aes256Cipher

logger = logging.getLogger(__name__)
MAX_ATTEMPTS = 3
LEASE = timedelta(minutes=2)


def stage_reset_delivery(uow: UnitOfWork, cipher: Aes256Cipher | Fernet, code: str) -> None:
    stage_challenge_delivery(
        uow, cipher, code, PasswordResetChallenge.__table__, _digest
    )


def stage_challenge_delivery(
    uow: UnitOfWork, cipher: Aes256Cipher | Fernet, code: str, jobs, digest_code
) -> None:
    result = uow.session.execute(
        jobs.update()
        .where(jobs.c.token_digest == digest_code(code))
        .values(
            delivery_payload=cipher.encrypt(code.encode("ascii")).decode("ascii"),
            delivery_due_at=datetime.now(UTC),
            delivery_attempts=0,
        )
    )
    if result.rowcount != 1:
        raise RuntimeError("Could not stage challenge email delivery")


def reset_delivery_is_current(recipient: str, code: str) -> bool:
    if not code.isascii():
        return False
    jobs = PasswordResetChallenge.__table__
    with UnitOfWork() as uow:
        return challenge_delivery_authorized(
            uow.session, jobs, digest=_digest(code),
            recipient=recipient, now=datetime.now(UTC),
        )


def email_change_delivery_authorized(jobs, *, digest: str, recipient: str) -> bool:
    """Reuse the existing challenge-delivery authorization boundary."""
    with UnitOfWork() as uow:
        return challenge_delivery_authorized(
            uow.session, jobs, digest=digest, recipient=recipient,
            now=datetime.now(UTC), email_change=True,
        )


def process_reset_delivery(sender) -> bool:
    return process_challenge_delivery(
        sender, PasswordResetChallenge.__table__, _digest, kind="password_reset"
    )


def process_challenge_delivery(
    sender, jobs, digest_code, *, kind: str, require_unverified: bool = False,
    email_change: bool = False,
) -> bool:
    now = datetime.now(UTC)
    with UnitOfWork() as uow:
        job = uow.session.execute(
            select(
                jobs.c.token_digest,
                jobs.c.email,
                jobs.c.delivery_payload,
                jobs.c.delivery_attempts,
            )
            .where(
                jobs.c.delivery_payload.is_not(None),
                jobs.c.delivery_due_at <= now,
                jobs.c.expires_at > now,
            )
            .order_by(jobs.c.delivery_due_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        ).one_or_none()
        if job is None:
            return False
        digest, recipient, payload, previous = job
        attempts = previous + 1
        claim = uow.session.execute(
            jobs.update()
            .where(
                jobs.c.token_digest == digest,
                jobs.c.delivery_attempts == previous,
                jobs.c.delivery_due_at <= now,
                jobs.c.expires_at > now,
            )
            .values(delivery_attempts=attempts, delivery_due_at=now + LEASE)
        )
        if claim.rowcount != 1:
            return False
        uow.commit()

    retry_at = None
    if attempts <= MAX_ATTEMPTS:
        try:
            code = (
                delivery_cipher()
                .decrypt(payload.encode("ascii"), ttl=900)
                .decode("ascii")
            )
            if digest_code(code) != digest:
                raise InvalidToken
            with UnitOfWork() as uow:
                active = challenge_delivery_authorized(
                    uow.session, jobs, digest=digest, recipient=recipient,
                    now=datetime.now(UTC), attempts=attempts,
                    require_unverified=require_unverified,
                    email_change=email_change,
                )
            if active:
                sender(recipient, code)
        except VerificationDeliveryError:
            logger.warning("Challenge email delivery failed kind=%s", kind)
            if attempts < MAX_ATTEMPTS:
                retry_at = datetime.now(UTC) + timedelta(seconds=15 * attempts)
        except (InvalidToken, UnicodeError, ValueError):
            logger.warning(
                "Discarded invalid challenge email delivery payload kind=%s", kind
            )

    with UnitOfWork() as uow:
        values = {"delivery_due_at": retry_at}
        if retry_at is None:
            values.update(delivery_payload=None, delivery_attempts=None)
        uow.session.execute(
            jobs.update()
            .where(
                jobs.c.token_digest == digest,
                jobs.c.delivery_attempts == attempts,
            )
            .values(**values)
        )
        uow.commit()
    return True
