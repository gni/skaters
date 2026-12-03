import logging

from fastapi import HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.modules.auth.contracts as auth_contracts
from app.modules.admin.public import record_security_event_async
from app.modules.auth import async_sessions
from app.modules.auth import sessions as security
from app.modules.auth.password_reset import invalidate_password_reset_async
from app.modules.auth.support import (
    _PASSWORD_CHANGE_ATTEMPTS,
    CookieToken,
    _reject_common_password,
)
from app.modules.users.public import get_active_password_hash_async, update_password_hash_async


async def change_password(
    request: Request,
    payload: auth_contracts.PasswordChange,
    response: Response,
    token: CookieToken,
    session: AsyncSession,
):
    identity = security.read_token(token, purpose="session") if token else None
    security.require_matching_session(
        request, identity.session_id if identity else None
    )
    user = await security.get_session_user_async(identity, session) if identity is not None else None
    if identity is None or user is None:
        raise HTTPException(status_code=401, detail="Sign in to change your password")
    user_id = user.id
    verified_hash = await get_active_password_hash_async(session, user_id, user.stable_id)
    if verified_hash is None:
        raise HTTPException(status_code=401, detail="Sign in again to change your password")
    await session.rollback()
    await run_in_threadpool(_PASSWORD_CHANGE_ATTEMPTS.check, user_id)
    if not await run_in_threadpool(security.verify_password, payload.current_password, verified_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    if payload.new_password == payload.current_password:
        raise HTTPException(
            status_code=400,
            detail="Choose a password different from your current password",
        )
    _reject_common_password(payload.new_password)
    new_hash = await run_in_threadpool(security.get_password_hash, payload.new_password)
    if not await async_sessions.lock_verified_password(user_id, verified_hash, session):
        raise HTTPException(
            status_code=401, detail="Sign in again to change your password"
        )
    if not await async_sessions.revoke_all_sessions(identity, session):
        raise HTTPException(
            status_code=401, detail="Sign in again to change your password"
        )
    await update_password_hash_async(session, user_id, new_hash)
    await invalidate_password_reset_async(user_id, session)
    await record_security_event_async(session, request, "password_changed", actor_id=user_id)
    await session.commit()
    logging.getLogger(__name__).info(
        "security_event=password_changed request_id=%s",
        getattr(request.state, "request_id", "unavailable"),
    )
    security.clear_auth_cookie(response)
    return {"message": "Password changed. Sign in with your new password."}
