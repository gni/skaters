"""Atomic session-account authorization during persistence migration.

Keep combined authorization predicates until an equivalent consistency model
can replace cross-schema SQL. Never expose account ORM instances or password hashes.
"""

from datetime import datetime

from sqlalchemy import select

from app.config import settings
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.modules.auth.models import AuthSession
from app.modules.users.models import Profile as _Profile, User as _User


from app.modules.auth.contracts import SessionAccountSnapshot, SessionProfileSnapshot


def _surface_session_eligibility(users, sessions):
    if settings.skaters_service_surface == "private":
        return users.is_superuser.is_(True) & sessions.admin_mfa_verified.is_(True)
    return users.is_superuser.is_(False) & sessions.admin_mfa_verified.is_(False)


def refresh_account_eligibility():
    """Account predicate for the atomic conditional refresh-token update."""
    users = _User.__table__
    sessions = AuthSession.__table__
    return (
        select(users.c.id)
        .where(
            users.c.id == sessions.c.user_id,
            users.c.stable_id == sessions.c.user_uuid,
            users.c.is_active.is_(True),
            _surface_session_eligibility(users.c, sessions.c),
        )
        .correlate(sessions)
        .exists()
    )


def _session_account_statement(user_id: int, session_id: str, now: datetime):
    return (
        select(
            _User.id, _User.stable_id, _User.email,
            _User.is_active, _User.is_superuser, _User.is_youth,
            _User.email_verified_at,
            _Profile.id.label('profile_id'), _Profile.username,
            _Profile.full_name, _Profile.country_code, _Profile.marker_emoji,
            _Profile.skate_cred, _Profile.level,
        )
        .select_from(_User)
        .join(AuthSession, (AuthSession.user_id == _User.id) &
              (AuthSession.user_uuid == _User.stable_id))
        .outerjoin(_Profile, _Profile.user_id == _User.id)
        .where(
            AuthSession.id == session_id,
            _User.id == user_id,
            AuthSession.expires_at > now,
            _User.is_active.is_(True),
            _surface_session_eligibility(_User, AuthSession),
        )
    )


def _snapshot(row) -> SessionAccountSnapshot | None:
    if row is None:
        return None
    profile = None
    if row.profile_id is not None:
        profile = SessionProfileSnapshot(
            row.username, row.full_name, row.country_code,
            row.marker_emoji, row.skate_cred, row.level,
        )
    return SessionAccountSnapshot(
        row.id, row.stable_id, row.email, bool(row.is_active),
        bool(row.is_superuser), bool(row.is_youth), profile,
        row.email_verified_at,
    )


def read_session_account(session: Session, user_id: int, session_id: str, now: datetime) -> SessionAccountSnapshot | None:
    return _snapshot(session.execute(_session_account_statement(user_id, session_id, now)).one_or_none())


async def read_session_account_async(session: AsyncSession, user_id: int, session_id: str, now: datetime) -> SessionAccountSnapshot | None:
    result = await session.execute(_session_account_statement(user_id, session_id, now))
    return _snapshot(result.one_or_none())


__all__ = [
    'SessionAccountSnapshot', 'read_session_account',
    'read_session_account_async', 'refresh_account_eligibility',
]
