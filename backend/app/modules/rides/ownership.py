"""Ride account eligibility through public domain contracts."""

from fastapi import HTTPException, Request
from sqlalchemy.exc import NoResultFound
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal, SessionIdentity, get_session_principal_async
from app.modules.users.public import get_active_account_uuid_async, lock_account_async


async def require_active_owner(session: AsyncSession, principal: Principal) -> None:
    current_uuid = await get_active_account_uuid_async(session, principal.id)
    if current_uuid is None or current_uuid != principal.stable_id:
        raise HTTPException(status_code=401, detail="Account unavailable")


async def lock_ride_owner(request: Request, session: AsyncSession, principal: Principal) -> None:
    session_id = getattr(request.state, 'authenticated_session_id', None)
    if not session_id:
        raise HTTPException(status_code=401, detail='Account unavailable')
    # Release the authentication read transaction before acquiring the existing
    # profile lock. This also serializes uploads, deletion and rename on SQLite.
    await session.rollback()
    try:
        await lock_account_async(session, principal.id)
    except NoResultFound:
        raise HTTPException(status_code=401, detail='Account unavailable') from None
    await require_active_owner(session, principal)
    current = await get_session_principal_async(SessionIdentity(principal.id, session_id), session)
    if current is None or current.stable_id != principal.stable_id:
        raise HTTPException(status_code=401, detail='Account unavailable')
