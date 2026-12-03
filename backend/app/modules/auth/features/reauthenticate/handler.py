from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.admin.public import record_security_event_async
from app.modules.auth import admin_mfa, async_sessions
from app.modules.auth import sessions as security
from app.modules.auth.contracts import Reauthenticate
from app.modules.auth.public import Principal
from app.modules.auth.support import _LOGIN_IP_ATTEMPTS, _PASSWORD_CHANGE_ATTEMPTS
from app.modules.users.public import get_active_password_hash_async, is_administrator_async
from app.shared.http.client_ip import rate_limit_ip_key


async def reauthenticate(
    request: Request,
    payload: Reauthenticate,
    principal: Principal,
    session: AsyncSession,
) -> dict[str, str]:
    session_id = getattr(request.state, "authenticated_session_id", None)
    if not session_id:
        raise HTTPException(status_code=401, detail="Could not validate credentials")
    identity = security.SessionIdentity(principal.id, session_id)
    password_hash = await get_active_password_hash_async(
        session, principal.id, principal.stable_id
    )
    await session.rollback()
    if password_hash is None:
        raise HTTPException(status_code=401, detail="Could not validate credentials")

    client_ip = request.client.host if request.client else "unknown"
    await run_in_threadpool(_LOGIN_IP_ATTEMPTS.check, rate_limit_ip_key(client_ip))
    await run_in_threadpool(_PASSWORD_CHANGE_ATTEMPTS.check, principal.id)
    if not await run_in_threadpool(security.verify_password, payload.password, password_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect")

    if not await async_sessions.lock_verified_password(principal.id, password_hash, session):
        raise HTTPException(status_code=401, detail="Could not validate credentials")

    if await is_administrator_async(session, principal.id):
        try:
            verified = await admin_mfa.consume_code_async(
                principal.id, payload.authenticator_code, session
            )
        except admin_mfa.AdminMfaConfigurationError:
            raise HTTPException(status_code=503, detail="Administrator sign-in is unavailable") from None
        if not verified:
            raise HTTPException(status_code=400, detail="A valid administrator authenticator code is required")

    if not await async_sessions.renew_authentication_time(identity, principal.stable_id, session):
        raise HTTPException(status_code=401, detail="Could not validate credentials")

    await record_security_event_async(
        session, request, "reauthentication_succeeded", actor_id=principal.id
    )
    await session.commit()
    return {"message": "Identity confirmed"}
