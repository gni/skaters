from fastapi import HTTPException, Request, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.modules.auth.contracts as auth_contracts
from app.config import settings
from app.modules.auth import async_sessions
from app.modules.auth import sessions as security
from app.modules.auth.support import _REGISTRATION_ATTEMPTS, _reject_common_password
from app.modules.users.public import create_account_async, registration_conflicts_async
from app.shared.http.client_ip import rate_limit_ip_key


async def register_new_user(
    user_in: auth_contracts.PublicRegistration, session: AsyncSession, response: Response, request: Request
):
    if not settings.public_registration_enabled:
        raise HTTPException(status_code=403, detail="Public registration is closed")
    if user_in.is_youth and not settings.youth_registration_enabled:
        raise HTTPException(status_code=403, detail="Youth registration is closed")
    client_ip = request.client.host if request.client else "unknown"
    await run_in_threadpool(_REGISTRATION_ATTEMPTS.check, rate_limit_ip_key(client_ip))
    _reject_common_password(user_in.password)
    if await registration_conflicts_async(session, user_in.email, user_in.username):
        raise HTTPException(
            status_code=409, detail="Email or username already registered"
        )
    await session.rollback()
    try:
        hashed_password = await run_in_threadpool(security.get_password_hash, user_in.password)
        user_id, result = await create_account_async(session, user_in, hashed_password)
        token, refresh_token, deadline = await async_sessions.start_refreshable_session(
            user_id, session
        )
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=409, detail="Email or username already registered"
        ) from exc
    security.set_auth_cookie(response, token)
    security.set_refresh_cookie(response, refresh_token, deadline)
    response.headers["Cache-Control"] = "no-store"
    return result
