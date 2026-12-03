from fastapi import HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.auth import async_sessions
from app.modules.auth import sessions as security
from app.modules.auth.support import _REFRESH_IP_ATTEMPTS
from app.shared.http.client_ip import rate_limit_ip_key


async def refresh_session(response: Response, request: Request, session: AsyncSession):
    client_ip = request.client.host if request.client else "unknown"
    await run_in_threadpool(_REFRESH_IP_ATTEMPTS.check, rate_limit_ip_key(client_ip))
    refresh_cookie = security.get_refresh_cookie(request)
    refresh_identity = security._parse_refresh_token(refresh_cookie)
    security.require_matching_session(
        request, refresh_identity[0] if refresh_identity else None
    )
    result = await async_sessions.rotate_refresh_token(refresh_cookie, session)
    await session.commit()
    if result is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired session",
            headers={"Cache-Control": "no-store"},
        )
    access, refresh, deadline = result
    security.set_auth_cookie(response, access)
    security.set_refresh_cookie(response, refresh, deadline)
    response.headers["Cache-Control"] = "no-store"
