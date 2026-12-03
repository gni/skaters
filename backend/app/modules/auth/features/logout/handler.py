from fastapi import HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth import async_sessions
from app.modules.auth import sessions as security
from app.modules.auth.support import CookieToken


async def logout(response: Response, request: Request, token: CookieToken, session: AsyncSession):
    identity = security.read_token(token, purpose="session") if token else None
    refresh_identity = (
        security._parse_refresh_token(security.get_refresh_cookie(request))
        if identity is None else None
    )
    session_id = (
        identity.session_id
        if identity else (refresh_identity[0] if refresh_identity else None)
    )
    security.require_matching_session(request, session_id)
    if identity is not None:
        await async_sessions.revoke_session(identity, session)
    else:
        await async_sessions.revoke_refresh_session(security.get_refresh_cookie(request), session)
    await session.commit()
    security.clear_auth_cookie(response)
    return {"message": "Logout successful"}


async def logout_all(request: Request, response: Response, token: CookieToken, session: AsyncSession):
    identity = security.read_token(token, purpose="session") if token else None
    security.require_matching_session(
        request, identity.session_id if identity else None
    )
    if identity is None or not await async_sessions.revoke_all_sessions(identity, session):
        raise HTTPException(status_code=401, detail="Sign in to revoke all sessions")
    await session.commit()
    security.clear_auth_cookie(response)
    return {"message": "Signed out of all devices"}
