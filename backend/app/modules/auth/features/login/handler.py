from hmac import digest

from fastapi import HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.config import settings
import app.modules.auth.contracts as auth_contracts
from app.modules.admin.public import record_security_event_async
from app.modules.auth import admin_mfa, async_sessions
from app.modules.auth import sessions as security
from app.modules.auth.support import (
    _DUMMY_PASSWORD_HASH,
    _LOGIN_ATTEMPTS,
    _LOGIN_IP_ATTEMPTS,
    _LOGIN_KEY,
)
from app.modules.users.public import (
    get_login_account_async,
    is_administrator_async,
    update_password_hash_async,
)
from app.shared.http.client_ip import rate_limit_ip_key


async def _record_rejected_login(session: AsyncSession, request: Request, action: str) -> None:
    await session.rollback()
    await record_security_event_async(session, request, action)
    await session.commit()


async def login_for_access_token(
    response: Response, user_data: auth_contracts.UserLogin, session: AsyncSession, request: Request
):
    client_ip = request.client.host if request.client else "unknown"
    await run_in_threadpool(_LOGIN_IP_ATTEMPTS.check, rate_limit_ip_key(client_ip))
    admin_login = isinstance(user_data, auth_contracts.AdminLogin)
    if admin_login != (settings.skaters_service_surface == "private"):
        raise HTTPException(status_code=404, detail="Not found")
    identifier = digest(_LOGIN_KEY, user_data.email.casefold().encode(), "sha256").hex()
    await run_in_threadpool(_LOGIN_ATTEMPTS.check, identifier)
    user = await get_login_account_async(session, user_data.email)
    password_hash = (
        user.hashed_password if user is not None and user.is_active else _DUMMY_PASSWORD_HASH
    )
    # The detached account snapshot needs no open database transaction.
    await session.rollback()
    password_matches = await run_in_threadpool(
        security.verify_password, user_data.password, password_hash
    )
    if user is None or not user.is_active or not password_matches:
        await _record_rejected_login(session, request, "login_password_rejected")
        raise HTTPException(status_code=401, detail="Incorrect email or password")
    # The email may have changed while password verification ran outside the
    # transaction. Do not establish a new session using the obsolete address.
    if not await async_sessions.lock_verified_password(
        user.id, password_hash, session, expected_email=user_data.email
    ):
        await _record_rejected_login(session, request, "login_password_rejected")
        raise HTTPException(status_code=401, detail="Incorrect email or password")
    is_admin = await is_administrator_async(session, user.id)
    if bool(is_admin) != admin_login:
        await _record_rejected_login(session, request, "login_password_rejected")
        raise HTTPException(status_code=401, detail="Incorrect email or password")
    if isinstance(user_data, auth_contracts.AdminLogin):
        try:
            verified = await admin_mfa.consume_code_async(
                user.id, user_data.authenticator_code, session
            )
        except admin_mfa.AdminMfaConfigurationError:
            raise HTTPException(
                status_code=503, detail="Administrator sign-in is unavailable"
            ) from None
        if not verified:
            await _record_rejected_login(session, request, "login_mfa_rejected")
            raise HTTPException(
                status_code=401,
                detail="A valid administrator authenticator code is required",
            )
    if security.password_needs_rehash(password_hash):
        new_hash = await run_in_threadpool(security.get_password_hash, user_data.password)
        await update_password_hash_async(session, user.id, new_hash)
    token, refresh_token, deadline = await async_sessions.start_refreshable_session(
        user.id, session, admin_mfa_verified=is_admin is True, credentials_verified=True
    )
    await record_security_event_async(session, request, "login_succeeded", actor_id=user.id)
    await session.commit()
    security.set_auth_cookie(response, token)
    security.set_refresh_cookie(response, refresh_token, deadline)
    response.headers["Cache-Control"] = "no-store"
    return {"message": "Login successful"}
