"""Email ownership challenges; callers authenticate the account and commit."""

import re
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import token_urlsafe

from app.integrations.challenge_authorization import challenge_delivery_authorized
from app.modules.auth.models import EmailVerificationChallenge
from app.modules.users.public import (
    get_active_account_uuid,
    lock_unverified_email,
    mark_email_verified,
)
from app.shared.db.unit_of_work import Transaction as UnitOfWork

_TOKEN_FORMAT = re.compile(r"[A-Za-z0-9_-]{43}")
_CHALLENGE_LIFETIME = timedelta(minutes=15)


def _lock_unverified_email(user_id: int, uow: UnitOfWork) -> str | None:
    return lock_unverified_email(uow.session, user_id)


def issue_email_verification(user_id: int, uow: UnitOfWork) -> tuple[str, str] | None:
    """Return (recipient, token) for delivery only after the caller commits."""
    email = _lock_unverified_email(user_id, uow)
    if email is None:
        return None
    owner_uuid = get_active_account_uuid(uow.session, user_id)
    if owner_uuid is None:
        return None
    token = token_urlsafe(32)
    challenges = EmailVerificationChallenge.__table__
    uow.session.execute(challenges.delete().where(challenges.c.user_id == user_id))
    uow.session.execute(
        challenges.insert().values(
            user_id=user_id,
            user_uuid=owner_uuid,
            email=email,
            token_digest=sha256(token.encode("ascii")).hexdigest(),
            expires_at=datetime.now(UTC) + _CHALLENGE_LIFETIME,
        )
    )
    return email, token


def _verification_digest(code: str) -> str:
    return sha256(code.encode("ascii")).hexdigest()


def stage_verification_delivery(uow: UnitOfWork, code: str) -> None:
    from app.modules.auth.reset_delivery import (
        delivery_cipher,
        stage_challenge_delivery,
    )

    stage_challenge_delivery(
        uow,
        delivery_cipher(),
        code,
        EmailVerificationChallenge.__table__,
        _verification_digest,
    )


def process_verification_delivery(sender) -> bool:
    from app.modules.auth.reset_delivery import process_challenge_delivery

    return process_challenge_delivery(
        sender,
        EmailVerificationChallenge.__table__,
        _verification_digest,
        require_unverified=True,
        kind="verification",
    )


def verification_delivery_is_current(recipient: str, code: str) -> bool:
    if not code.isascii():
        return False
    with UnitOfWork() as uow:
        return challenge_delivery_authorized(
            uow.session, EmailVerificationChallenge.__table__,
            digest=_verification_digest(code), recipient=recipient,
            now=datetime.now(UTC), require_unverified=True,
        )


def redeem_email_verification(user_id: int, token: str, uow: UnitOfWork) -> bool:
    """Consume a current challenge and record ownership in one transaction."""
    if _TOKEN_FORMAT.fullmatch(token) is None:
        return False
    email = _lock_unverified_email(user_id, uow)
    if email is None:
        return False
    owner_uuid = get_active_account_uuid(uow.session, user_id)
    if owner_uuid is None:
        return False
    now = datetime.now(UTC)
    challenges = EmailVerificationChallenge.__table__
    result = uow.session.execute(
        challenges.delete().where(
            challenges.c.user_id == user_id,
            challenges.c.user_uuid == owner_uuid,
            challenges.c.email == email,
            challenges.c.token_digest == sha256(token.encode("ascii")).hexdigest(),
            challenges.c.expires_at > now,
        )
    )
    if result.rowcount != 1:
        return False
    mark_email_verified(uow.session, user_id, now)
    return True
