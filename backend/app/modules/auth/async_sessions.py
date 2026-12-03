"""Asynchronous session mutations. Callers own transactions."""

from datetime import UTC, datetime, timedelta
from secrets import token_hex
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.integrations.auth_accounts import refresh_account_eligibility
from app.modules.auth import sessions as security
from app.modules.auth.models import AuthSession, SpentRefreshToken
from app.modules.users.public import get_active_account_uuid_async, lock_active_account_for_auth_async


async def lock_verified_password(
    user_id: int, verified_hash: str, session: AsyncSession,
    *, expected_email: str | None = None,
) -> bool:
    return await lock_active_account_for_auth_async(
        session, user_id, verified_hash=verified_hash, expected_email=expected_email
    )


async def renew_authentication_time(
    identity: security.SessionIdentity, owner_uuid: UUID, session: AsyncSession
) -> bool:
    """Renew authentication freshness after credentials have been verified under the account lock."""
    now = datetime.now(UTC)
    sessions = AuthSession.__table__
    result = await session.execute(
        sessions.update().where(
            sessions.c.id == identity.session_id,
            sessions.c.user_id == identity.user_id,
            sessions.c.user_uuid == owner_uuid,
            sessions.c.expires_at > now,
            refresh_account_eligibility(),
        ).values(auth_time=now)
    )
    return result.rowcount == 1


async def start_refreshable_session(
    user_id: int,
    session: AsyncSession,
    *,
    admin_mfa_verified: bool = False,
    credentials_verified: bool = False,
) -> tuple[str, str, datetime]:
    if admin_mfa_verified != (settings.skaters_service_surface == "private"):
        raise HTTPException(status_code=401, detail="Account unavailable")
    if not await lock_active_account_for_auth_async(session, user_id):
        raise HTTPException(status_code=401, detail="Account unavailable")
    owner_uuid = await get_active_account_uuid_async(session, user_id)
    if owner_uuid is None:
        raise HTTPException(status_code=401, detail="Account unavailable")
    now = datetime.now(UTC)
    expires_at = now + timedelta(minutes=settings.access_token_expire_minutes)
    deadline = now + security.REFRESH_SESSION_LIFETIME
    identity = security.SessionIdentity(user_id, token_hex(32))
    await session.execute(delete(AuthSession).where(AuthSession.expires_at <= now))
    sessions = AuthSession
    keep_ids = list(await session.scalars(
        select(sessions.id)
        .where(sessions.user_id == user_id)
        .order_by(sessions.expires_at.desc(), sessions.id.desc())
        .limit(security.MAX_ACTIVE_SESSIONS - 1)
    ))
    await session.execute(
        delete(sessions).where(
            sessions.user_id == user_id,
            sessions.id.not_in(keep_ids),
        )
    )
    secret = token_hex(32)
    session.add(sessions(
        id=identity.session_id,
        user_id=user_id,
        user_uuid=owner_uuid,
        expires_at=deadline,
        refresh_token_hash=security._refresh_digest(secret),
        admin_mfa_verified=admin_mfa_verified,
        auth_time=now if credentials_verified else None,
    ))
    access_token = security.create_access_token(
        identity, min(expires_at, deadline), purpose="session"
    )
    return access_token, f"{identity.session_id}.{secret}", deadline


async def rotate_refresh_token(
    token: str | None, session: AsyncSession
) -> tuple[str, str, datetime] | None:
    parsed = security._parse_refresh_token(token)
    if parsed is None:
        return None
    session_id, digest = parsed
    now = datetime.now(UTC)
    next_secret = token_hex(32)
    sessions = AuthSession.__table__
    eligible_user = refresh_account_eligibility()
    result = await session.execute(
        sessions.update()
        .where(
            sessions.c.id == session_id,
            sessions.c.refresh_token_hash == digest,
            sessions.c.expires_at > now,
            eligible_user,
        )
        .values(refresh_token_hash=security._refresh_digest(next_secret))
        .returning(sessions.c.user_id, sessions.c.expires_at)
    )
    row = result.one_or_none()
    spent = SpentRefreshToken.__table__
    if row is None:
        cutoff = datetime.now(UTC) - security.REFRESH_REPLAY_OVERLAP
        used = select(spent.c.session_id).where(
            spent.c.session_id == session_id,
            spent.c.token_hash == digest,
            spent.c.spent_at < cutoff,
        )
        await session.execute(sessions.delete().where(sessions.c.id.in_(used), eligible_user))
        return None
    user_id, deadline = row
    cap_reached = await session.scalar(
        select(spent.c.token_hash)
        .where(spent.c.session_id == session_id)
        .order_by(spent.c.token_hash)
        .offset(security.MAX_SESSION_ROTATIONS - 1)
        .limit(1)
    )
    if cap_reached is not None:
        await session.execute(sessions.delete().where(sessions.c.id == session_id))
        return None
    await session.execute(
        spent.insert().values(
            session_id=session_id,
            token_hash=digest,
            spent_at=datetime.now(UTC),
        )
    )
    if deadline.tzinfo is None:
        deadline = deadline.replace(tzinfo=UTC)
    expires_at = min(
        deadline, now + timedelta(minutes=settings.access_token_expire_minutes)
    )
    access_token = security.create_access_token(
        security.SessionIdentity(user_id, session_id), expires_at, purpose="session"
    )
    return access_token, f"{session_id}.{next_secret}", deadline


async def revoke_refresh_session(token: str | None, session: AsyncSession) -> None:
    parsed = security._parse_refresh_token(token)
    if parsed is None:
        return
    session_id, digest = parsed
    sessions = AuthSession.__table__
    revoked = await session.execute(
        sessions.delete().where(
            sessions.c.id == session_id,
            sessions.c.refresh_token_hash == digest,
            refresh_account_eligibility(),
        )
    )
    if revoked.rowcount == 1:
        return
    spent = SpentRefreshToken.__table__
    used = select(spent.c.session_id).where(
        spent.c.session_id == session_id,
        spent.c.token_hash == digest,
    )
    await session.execute(
        sessions.delete().where(
            sessions.c.id == session_id,
            sessions.c.id.in_(used),
            refresh_account_eligibility(),
        )
    )


async def revoke_session(identity: security.SessionIdentity, session: AsyncSession) -> None:
    await session.execute(
        delete(AuthSession).where(
            AuthSession.id == identity.session_id,
            AuthSession.user_id == identity.user_id,
        )
    )


async def revoke_all_sessions(
    identity: security.SessionIdentity, session: AsyncSession
) -> bool:
    # Serialize logout-all with session creation using the same account row.
    if not await lock_active_account_for_auth_async(session, identity.user_id):
        return False
    if await security.get_session_user_async(identity, session) is None:
        return False
    result = await session.execute(
        delete(AuthSession).where(
            AuthSession.id == identity.session_id,
            AuthSession.user_id == identity.user_id,
            AuthSession.expires_at > datetime.now(UTC),
        )
    )
    if result.rowcount != 1:
        return False
    await session.execute(
        delete(AuthSession).where(AuthSession.user_id == identity.user_id)
    )
    return True
