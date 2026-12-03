"""Serialize check-in changes and verify the authenticated immutable owner."""

from fastapi import HTTPException, Request
from sqlalchemy.exc import NoResultFound
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal, SessionIdentity, get_session_principal_async
from app.modules.users.public import ParkProfileSnapshot, lock_park_profile_async


async def lock_check_in_owner(request: Request, session: AsyncSession, principal: Principal) -> ParkProfileSnapshot:
    session_id = getattr(request.state, 'authenticated_session_id', None)
    if not session_id:
        raise HTTPException(status_code=401, detail='Account unavailable')
    await session.rollback()
    try:
        profile = await lock_park_profile_async(session, principal.id)
    except NoResultFound:
        raise HTTPException(status_code=401, detail='Account unavailable') from None
    current = await get_session_principal_async(SessionIdentity(principal.id, session_id), session)
    if current is None or current.stable_id != principal.stable_id:
        raise HTTPException(status_code=401, detail='Account unavailable')
    return profile
