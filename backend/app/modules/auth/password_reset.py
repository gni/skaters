"""Single-use password reset challenges. Callers own the transaction."""

import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import token_urlsafe

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.models import AuthSession, PasswordResetChallenge
from app.modules.users.public import (
    find_verified_email_account,
    get_active_account_uuid,
    lock_verified_email_account,
    update_password_hash,
)
from app.shared.security.password import get_password_hash
from app.shared.db.unit_of_work import Transaction as UnitOfWork

_TOKEN_FORMAT = re.compile(r"[A-Za-z0-9_-]{43}")
_LIFETIME = timedelta(minutes=15)


def _digest(token: str) -> str:
    return sha256(token.encode("ascii")).hexdigest()


def _lock_verified_account(user_id: int, email: str, uow: UnitOfWork) -> bool:
    return lock_verified_email_account(uow.session, user_id, email)


async def invalidate_password_reset_async(user_id: int, session: AsyncSession) -> None:
    challenges = PasswordResetChallenge.__table__
    await session.execute(challenges.delete().where(challenges.c.user_id == user_id))


def invalidate_password_reset(user_id: int, uow: UnitOfWork) -> None:
    """Remove a pending reset while holding the account write lock."""
    challenges = PasswordResetChallenge.__table__
    uow.session.execute(challenges.delete().where(challenges.c.user_id == user_id))


def issue_password_reset(email: str, uow: UnitOfWork) -> tuple[str, str] | None:
    """Return a recipient and code for delivery only after the caller commits."""
    user_id = find_verified_email_account(uow.session, email)
    if user_id is None or not _lock_verified_account(user_id, email, uow):
        return None
    owner_uuid = get_active_account_uuid(uow.session, user_id)
    if owner_uuid is None:
        return None

    now = datetime.now(UTC)
    challenges = PasswordResetChallenge.__table__
    pending = uow.session.execute(
        select(challenges.c.user_id).where(
            challenges.c.user_id == user_id,
            challenges.c.email == email,
            challenges.c.expires_at > now,
        )
    ).scalar_one_or_none()
    if pending is not None:
        return None

    invalidate_password_reset(user_id, uow)
    token = token_urlsafe(32)
    uow.session.execute(
        challenges.insert().values(
            user_id=user_id,
            user_uuid=owner_uuid,
            email=email,
            token_digest=_digest(token),
            expires_at=now + _LIFETIME,
        )
    )
    return email, token


def redeem_password_reset(
    token: str,
    new_password: str,
    uow: UnitOfWork,
    *,
    screen_password: Callable[[str], None] | None = None,
) -> bool:
    """Consume the code, replace the password, and revoke all sessions atomically."""
    if _TOKEN_FORMAT.fullmatch(token) is None:
        return False
    challenges = PasswordResetChallenge.__table__
    digest = _digest(token)
    challenge = uow.session.execute(
        select(challenges.c.user_id, challenges.c.email).where(
            challenges.c.token_digest == digest,
            challenges.c.expires_at > datetime.now(UTC),
        )
    ).one_or_none()
    if challenge is None:
        return False
    user_id, email = challenge
    if screen_password is not None:
        screen_password(new_password)
    new_hash = get_password_hash(new_password)
    if not _lock_verified_account(user_id, email, uow):
        return False
    owner_uuid = get_active_account_uuid(uow.session, user_id)
    if owner_uuid is None:
        return False
    consumed = uow.session.execute(
        challenges.delete().where(
            challenges.c.user_id == user_id,
            challenges.c.user_uuid == owner_uuid,
            challenges.c.email == email,
            challenges.c.token_digest == digest,
            challenges.c.expires_at > datetime.now(UTC),
        )
    )
    if consumed.rowcount != 1:
        return False

    update_password_hash(uow.session, user_id=user_id, new_hash=new_hash)
    sessions = AuthSession.__table__
    uow.session.execute(sessions.delete().where(sessions.c.user_id == user_id))
    return True
