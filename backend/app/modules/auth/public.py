"""Authenticated request identities exposed to business modules."""

from dataclasses import dataclass
from uuid import UUID
from typing import Annotated

from datetime import datetime

from fastapi import Depends, Request
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

import app.modules.users.contracts as users_contracts
from app.modules.auth.contracts import SessionAccountSnapshot
from app.modules.auth import sessions as security
from app.modules.auth.mfa_management import (
    EnrollmentSnapshot,
    get_enrollment_snapshot,
    save_enrollment,
)
from app.modules.auth.email_verification import (
    process_verification_delivery,
    verification_delivery_is_current,
)
from app.modules.auth.reset_delivery import (
    delivery_cipher,
    process_reset_delivery,
    reset_delivery_is_current,
)
from app.modules.auth.models import AdminMfa, AuthSession, EmailChangeChallenge, EmailVerificationChallenge, PasswordResetChallenge, SpentRefreshToken
from app.modules.auth.email_change import process_email_change_delivery
from app.shared.db.async_dependencies import AsyncRequestSession

# Request authentication and session-binding contract.
from app.modules.auth.sessions import (
    SESSION_BINDING_HEADER,
    SessionIdentity,
    clear_auth_cookie,
    get_token_from_cookie,
    matches_session_binding,
    read_token,
    session_binding,
)


@dataclass(frozen=True, slots=True)
class Principal:
    id: int
    is_youth: bool
    is_superuser: bool
    username: str | None
    stable_id: UUID


def _principal(user: SessionAccountSnapshot) -> Principal:
    return Principal(
        user.id,
        bool(user.is_youth),
        bool(user.is_superuser),
        user.profile.username if user.profile else None,
        user.stable_id,
    )


async def get_async_principal(
    request: Request,
    token: Annotated[str | None, Depends(security.get_token_from_cookie)],
    session: AsyncRequestSession,
) -> Principal:
    user = await security.authenticate_request_async(request, token, session)
    return _principal(user)


async def get_async_account(
    request: Request,
    token: Annotated[str | None, Depends(security.get_token_from_cookie)],
    session: AsyncRequestSession,
) -> users_contracts.User:
    user = await security.authenticate_request_async(request, token, session)
    return users_contracts.User.model_validate(user)


@dataclass(frozen=True, slots=True)
class AuthenticatedAccount:
    account: users_contracts.User
    stable_id: UUID


async def get_async_account_with_identity(
    request: Request,
    token: Annotated[str | None, Depends(security.get_token_from_cookie)],
    session: AsyncRequestSession,
) -> AuthenticatedAccount:
    """Return the profile and immutable identity from one authenticated snapshot."""
    user = await security.authenticate_request_async(request, token, session)
    return AuthenticatedAccount(
        account=users_contracts.User.model_validate(user),
        stable_id=user.stable_id,
    )


async def get_async_admin_principal(
    request: Request,
    token: Annotated[str | None, Depends(security.get_token_from_cookie)],
    session: AsyncRequestSession,
) -> Principal:
    user = await security.authenticate_request_async(request, token, session)
    return _principal(security.get_current_admin_user(user))


async def require_recent_account_auth_async(
    request: Request,
    user: Annotated[Principal, Depends(get_async_principal)],
    session: AsyncRequestSession,
) -> None:
    await security.require_recent_auth_async(
        request, user.id, user.is_superuser, session, admin=False
    )


async def require_recent_admin_auth_async(
    request: Request, user: Principal, session: AsyncRequestSession
) -> None:
    await security.require_recent_auth_async(
        request, user.id, user.is_superuser, session, admin=True
    )


async def get_session_principal_async(
    identity: security.SessionIdentity, session: AsyncSession
) -> Principal | None:
    user = await security.get_session_user_async(identity, session)
    return _principal(user) if user is not None else None


def revoke_account_credentials(session: Session, user_id: int) -> None:
    """Revoke sessions and pending challenges within the caller's transaction."""
    for model in (EmailChangeChallenge, AuthSession, PasswordResetChallenge, EmailVerificationChallenge):
        table = model.__table__
        session.execute(delete(table).where(table.c.user_id == user_id))


async def revoke_account_credentials_async(session: AsyncSession, user_id: int) -> None:
    """Revoke sessions and challenges without deleting MFA enrollment."""
    await session.execute(delete(SpentRefreshToken).where(
        SpentRefreshToken.session_id.in_(select(AuthSession.id).where(AuthSession.user_id == user_id))
    ))
    for model in (EmailChangeChallenge, AuthSession, PasswordResetChallenge, EmailVerificationChallenge):
        await session.execute(delete(model).where(model.user_id == user_id))


async def erase_account_credentials_async(session: AsyncSession, user_id: int) -> None:
    """Erase authentication state inside the account-deletion transaction.

    Delete dependent refresh records explicitly for SQLite as well as PostgreSQL.
    The caller must hold the account lock and have verified its immutable identity.
    """
    await session.execute(delete(SpentRefreshToken).where(
        SpentRefreshToken.session_id.in_(select(AuthSession.id).where(AuthSession.user_id == user_id))
    ))
    for model in (EmailChangeChallenge, AuthSession, PasswordResetChallenge, EmailVerificationChallenge, AdminMfa):
        await session.execute(delete(model).where(model.user_id == user_id))


def purge_expired(session: Session, cutoff: datetime) -> None:
    for model in (EmailChangeChallenge, AuthSession, EmailVerificationChallenge, PasswordResetChallenge):
        session.execute(delete(model).where(model.expires_at <= cutoff))


__all__ = [
    "delivery_cipher",
    "process_reset_delivery",
    "process_email_change_delivery",
    "process_verification_delivery",
    "reset_delivery_is_current",
    "verification_delivery_is_current",
    "EnrollmentSnapshot",
    "get_enrollment_snapshot",
    "save_enrollment",
    "revoke_account_credentials",
    "revoke_account_credentials_async",
    "erase_account_credentials_async",
    "purge_expired",
    "SESSION_BINDING_HEADER",
    "clear_auth_cookie",
    "Principal",
    "SessionIdentity",
    "get_async_admin_principal",
    "get_async_principal",
    "get_async_account",
    "AuthenticatedAccount",
    "get_async_account_with_identity",
    "get_session_principal_async",
    "get_token_from_cookie",
    "matches_session_binding",
    "read_token",
    "require_recent_account_auth_async",
    "require_recent_admin_auth_async",
    "session_binding",
]
