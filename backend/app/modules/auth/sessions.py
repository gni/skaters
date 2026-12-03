from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from secrets import token_hex
from typing import Annotated, Literal

import jwt
from fastapi import Depends, HTTPException, Request, Response, status
from jwt.exceptions import InvalidTokenError
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import settings
from app.modules.auth.contracts import SessionAccountSnapshot
from app.integrations.auth_accounts import (
    read_session_account,
    read_session_account_async,
    refresh_account_eligibility,
)
from app.modules.auth.models import AuthSession, SpentRefreshToken
from app.modules.users.public import (
    get_active_account_uuid,
    lock_active_account_for_auth,
    update_password_hash,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.shared.db.unit_of_work import Transaction as UnitOfWork
from app.shared.security.password import (  # noqa: F401 - compatibility exports
    get_password_hash,
    password_needs_rehash,
    verify_password,
)

TokenPurpose = Literal["session", "location_ws"]
TOKEN_ISSUER = "skaters-api"
TOKEN_AUDIENCE = "skaters-private-console" if settings.skaters_service_surface == "private" else "skaters-browser"


@dataclass(frozen=True)
class SessionIdentity:
    user_id: int
    session_id: str


def create_access_token(
    identity: SessionIdentity, expires_at: datetime, *, purpose: TokenPurpose
) -> str:
    claims = {
        "iss": TOKEN_ISSUER,
        "aud": TOKEN_AUDIENCE,
        "sub": str(identity.user_id),
        "sid": identity.session_id,
        "exp": expires_at,
        "purpose": purpose,
    }
    return jwt.encode(claims, settings.secret_key, algorithm=settings.algorithm)


def set_auth_cookie(response: Response, token: str):
    expires_dt = datetime.now(UTC) + timedelta(
        minutes=settings.access_token_expire_minutes
    )
    response.set_cookie(
        key=settings.session_cookie_name,
        value=token,
        httponly=True,
        samesite=settings.cookie_samesite,
        secure=settings.cookie_secure,
        max_age=settings.access_token_expire_minutes * 60,
        expires=expires_dt,
        path="/",
    )


def _delete_cookie_pair(response: Response, name: str) -> None:
    for key in (name, f"{name}_refresh"):
        response.delete_cookie(
            key=key,
            httponly=True,
            samesite=settings.cookie_samesite,
            secure=settings.cookie_secure,
            path="/",
        )


def _clear_legacy_cookies(response: Response) -> None:
    if settings.session_cookie_name != settings.access_token_cookie_name:
        _delete_cookie_pair(response, settings.access_token_cookie_name)


def clear_auth_cookie(response: Response):
    _delete_cookie_pair(response, settings.session_cookie_name)
    _clear_legacy_cookies(response)


def get_token_from_cookie(request: Request) -> str | None:
    return request.cookies.get(settings.session_cookie_name)


def verification_keys():
    from datetime import datetime

    yield settings.secret_key
    previous = settings.previous_secret_key
    expires = settings.previous_secret_key_expires_at
    if previous is not None and expires is not None and datetime.now(UTC) < expires:
        yield previous.get_secret_value()


def read_token(token: str, *, purpose: TokenPurpose) -> SessionIdentity | None:
    try:
        for key in verification_keys():
            try:
                payload = jwt.decode(
                    token,
                    key,
                    algorithms=[settings.algorithm],
                    issuer=TOKEN_ISSUER,
                    audience=TOKEN_AUDIENCE,
                    options={"require": ["iss", "aud", "exp", "sub", "sid", "purpose"]},
                )
            except jwt.exceptions.InvalidSignatureError:
                continue
            break
        else:
            return None
        session_id = payload.get("sid")
        user_id = int(payload["sub"])
    except (InvalidTokenError, ValueError, TypeError, OverflowError, RecursionError):
        return None
    if (
        payload.get("purpose") != purpose
        or not isinstance(session_id, str)
        or len(session_id) != 64
        or not 0 < user_id < 2**63
    ):
        return None
    return SessionIdentity(user_id, session_id)


def get_session_user(identity: SessionIdentity, session: Session) -> SessionAccountSnapshot | None:
    return read_session_account(session, identity.user_id, identity.session_id, datetime.now(UTC))


async def get_session_user_async(identity: SessionIdentity, session: AsyncSession) -> SessionAccountSnapshot | None:
    return await read_session_account_async(session, identity.user_id, identity.session_id, datetime.now(UTC))


def lock_verified_password(user_id: int, verified_hash: str, session: Session) -> bool:
    return lock_active_account_for_auth(session, user_id, verified_hash=verified_hash)


MAX_ACTIVE_SESSIONS = 5


def start_session(user_id: int, session: Session) -> str:
    access_token, _, _ = _start_session(user_id, session, refreshable=False)
    return access_token


REFRESH_SESSION_LIFETIME = timedelta(hours=8) if settings.skaters_service_surface == "private" else timedelta(days=7)
REFRESH_REPLAY_OVERLAP = timedelta(seconds=10)
MAX_SESSION_ROTATIONS = 4096


def _refresh_digest(secret: str) -> str:
    from hashlib import sha256

    payload = secret.encode("ascii")
    if settings.skaters_service_surface == "private":
        payload = b"skaters-private-console:v1\x00" + payload
    return sha256(payload).hexdigest()


def start_refreshable_session(
    user_id: int,
    session: Session,
    *,
    admin_mfa_verified: bool = False,
    credentials_verified: bool = False,
) -> tuple[str, str, datetime]:
    access_token, refresh_token, deadline = _start_session(
        user_id,
        session,
        refreshable=True,
        admin_mfa_verified=admin_mfa_verified,
        credentials_verified=credentials_verified,
    )
    if refresh_token is None:
        raise RuntimeError("Refreshable session did not produce a refresh token")
    return access_token, refresh_token, deadline


def _start_session(
    user_id: int,
    session: Session,
    *,
    refreshable: bool,
    admin_mfa_verified: bool = False,
    credentials_verified: bool = False,
) -> tuple[str, str | None, datetime]:
    if admin_mfa_verified != (settings.skaters_service_surface == "private"):
        raise HTTPException(status_code=401, detail="Account unavailable")
    if not lock_active_account_for_auth(session, user_id):
        raise HTTPException(status_code=401, detail="Account unavailable")
    owner_uuid = get_active_account_uuid(session, user_id)
    if owner_uuid is None:
        raise HTTPException(status_code=401, detail="Account unavailable")
    now = datetime.now(UTC)
    expires_at = now + timedelta(minutes=settings.access_token_expire_minutes)
    session_expires_at = now + REFRESH_SESSION_LIFETIME if refreshable else expires_at
    identity = SessionIdentity(user_id, token_hex(32))
    session.execute(
        delete(AuthSession).where(AuthSession.expires_at <= now)
    )
    sessions = AuthSession
    keep_ids = list(
        session.scalars(
            select(sessions.id)
            .where(sessions.user_id == user_id)
            .order_by(sessions.expires_at.desc(), sessions.id.desc())
            .limit(MAX_ACTIVE_SESSIONS - 1)
        )
    )
    session.execute(
        delete(sessions).where(
            sessions.user_id == user_id,
            sessions.id.not_in(keep_ids),
        )
    )
    secret = token_hex(32) if refreshable else None
    session.add(
        sessions(
            id=identity.session_id,
            user_id=user_id,
            user_uuid=owner_uuid,
            expires_at=session_expires_at,
            refresh_token_hash=_refresh_digest(secret) if secret is not None else None,
            admin_mfa_verified=admin_mfa_verified,
            auth_time=now if credentials_verified else None,
        )
    )
    access_token = create_access_token(
        identity, min(expires_at, session_expires_at), purpose="session"
    )
    refresh_token = f"{identity.session_id}.{secret}" if secret is not None else None
    return access_token, refresh_token, session_expires_at


def _parse_refresh_token(token: str | None) -> tuple[str, str] | None:
    if token is None or len(token) != 129:
        return None
    session_id, separator, secret = token.partition(".")
    if (
        not separator
        or len(session_id) != 64
        or any(c not in "0123456789abcdef" for c in session_id + secret)
    ):
        return None
    return session_id, _refresh_digest(secret)


def rotate_refresh_token(
    token: str | None, uow: UnitOfWork
) -> tuple[str, str, datetime] | None:
    parsed = _parse_refresh_token(token)
    if parsed is None:
        return None
    session_id, digest = parsed
    now = datetime.now(UTC)
    next_secret = token_hex(32)
    sessions = AuthSession.__table__
    eligible_user = refresh_account_eligibility()
    row = uow.session.execute(
        sessions.update()
        .where(
            sessions.c.id == session_id,
            sessions.c.refresh_token_hash == digest,
            sessions.c.expires_at > now,
            eligible_user,
        )
        .values(refresh_token_hash=_refresh_digest(next_secret))
        .returning(sessions.c.user_id, sessions.c.expires_at)
    ).one_or_none()
    spent = SpentRefreshToken.__table__
    if row is None:
        cutoff = datetime.now(UTC) - REFRESH_REPLAY_OVERLAP
        used = select(spent.c.session_id).where(
            spent.c.session_id == session_id,
            spent.c.token_hash == digest,
            spent.c.spent_at < cutoff,
        )
        uow.session.execute(sessions.delete().where(sessions.c.id.in_(used), eligible_user))
        return None
    user_id, deadline = row
    cap_reached = uow.session.scalar(
        select(spent.c.token_hash)
        .where(spent.c.session_id == session_id)
        .order_by(spent.c.token_hash)
        .offset(MAX_SESSION_ROTATIONS - 1)
        .limit(1)
    )
    if cap_reached is not None:
        uow.session.execute(sessions.delete().where(sessions.c.id == session_id))
        return None
    uow.session.execute(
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
    access_token = create_access_token(
        SessionIdentity(user_id, session_id), expires_at, purpose="session"
    )
    return access_token, f"{session_id}.{next_secret}", deadline


def get_refresh_cookie(request: Request) -> str | None:
    return request.cookies.get(f"{settings.session_cookie_name}_refresh")


def set_refresh_cookie(response: Response, token: str, deadline: datetime) -> None:
    response.set_cookie(
        key=f"{settings.session_cookie_name}_refresh",
        value=token,
        httponly=True,
        samesite=settings.cookie_samesite,
        secure=settings.cookie_secure,
        max_age=max(0, int((deadline - datetime.now(UTC)).total_seconds())),
        expires=deadline,
        path="/",
    )
    _clear_legacy_cookies(response)


def revoke_refresh_session(token: str | None, uow: UnitOfWork) -> None:
    parsed = _parse_refresh_token(token)
    if parsed is None:
        return
    session_id, digest = parsed
    sessions = AuthSession.__table__
    revoked = uow.session.execute(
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
    uow.session.execute(
        sessions.delete().where(
            sessions.c.id == session_id,
            sessions.c.id.in_(used),
            refresh_account_eligibility(),
        )
    )


def revoke_session(identity: SessionIdentity, uow: UnitOfWork) -> None:
    uow.session.execute(
        delete(AuthSession).where(
            AuthSession.id == identity.session_id,
            AuthSession.user_id == identity.user_id,
        )
    )


def revoke_all_sessions(identity: SessionIdentity, uow: UnitOfWork) -> bool:
    # Serialize logout-all with session creation, which locks this same user row.
    if not lock_active_account_for_auth(uow.session, identity.user_id) or get_session_user(identity, uow.session) is None:
        return False
    result = uow.session.execute(
        delete(AuthSession).where(
            AuthSession.id == identity.session_id,
            AuthSession.user_id == identity.user_id,
            AuthSession.expires_at > datetime.now(UTC),
        )
    )
    if result.rowcount != 1:
        return False
    uow.session.execute(
        delete(AuthSession).where(AuthSession.user_id == identity.user_id)
    )
    return True


SESSION_BINDING_HEADER = "X-Skater-Session"


def matches_session_binding(binding: str, session_id: str) -> bool:
    from hmac import compare_digest

    return (
        len(binding) == 64
        and binding.isascii()
        and any(
            compare_digest(binding, session_binding(session_id, key=key))
            for key in verification_keys()
        )
    )


def session_binding(session_id: str, *, key: str | None = None) -> str:
    from hmac import digest

    return digest(
        (settings.secret_key if key is None else key).encode(),
        b"skaters:tab-session:v1:" + session_id.encode("ascii"),
        "sha256",
    ).hex()


def require_matching_session(request: Request, session_id: str | None) -> None:
    expected = request.headers.get(SESSION_BINDING_HEADER)
    if expected is None or session_id is None:
        return
    if (
        len(expected) != 64
        or not expected.isascii()
        or not matches_session_binding(expected, session_id)
    ):
        raise HTTPException(
            status_code=409,
            detail="Your session changed in another tab. Reload before continuing.",
        )


async def authenticate_request_async(
    request: Request, token: str | None, session: AsyncSession
) -> SessionAccountSnapshot:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
    )
    if token is None:
        raise credentials_exception
    identity = read_token(token, purpose="session")
    user = await get_session_user_async(identity, session) if identity is not None else None
    if user is None or identity is None:
        raise credentials_exception
    require_matching_session(request, identity.session_id)
    request.state.authenticated_session_id = identity.session_id
    request.state.authenticated_user_id = user.id
    return user


def get_current_admin_user(current_user: SessionAccountSnapshot) -> SessionAccountSnapshot:
    if not current_user.is_superuser:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="The user doesn't have enough privileges",
        )
    return current_user


def _recent_auth_statement(
    request: Request, user_id: int, is_superuser: bool, *, admin: bool
):
    now = datetime.now(UTC)
    session = AuthSession
    query = select(session.id).where(
        session.id == getattr(request.state, "authenticated_session_id", None),
        session.user_id == user_id,
        session.expires_at > now,
        session.auth_time > now - timedelta(minutes=5),
        session.auth_time <= now,
    )
    if admin or is_superuser:
        query = query.where(session.admin_mfa_verified.is_(True))
    return query


def _check_recent_auth_result(result: str | None, *, admin: bool) -> None:
    if result is None:
        detail = "recent_admin_auth_required" if admin else "recent_auth_required"
        raise HTTPException(status_code=403, detail=detail)


async def require_recent_auth_async(
    request: Request, user_id: int, is_superuser: bool, db: AsyncSession, *, admin: bool
) -> None:
    query = _recent_auth_statement(request, user_id, is_superuser, admin=admin)
    _check_recent_auth_result(await db.scalar(query), admin=admin)


def upgrade_password_hash(user_id: int, plain_password: str, uow: UnitOfWork) -> None:
    new_hash = get_password_hash(plain_password)
    update_password_hash(uow.session, user_id=user_id, new_hash=new_hash)
