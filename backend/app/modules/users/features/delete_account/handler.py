from fastapi import HTTPException, Request, Response
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.admin.public import record_security_event_async
from app.modules.auth.public import (
    Principal,
    SessionIdentity,
    clear_auth_cookie,
    erase_account_credentials_async,
    get_session_principal_async,
    require_recent_account_auth_async,
)
from app.modules.friends.public import erase_account_relationships_async
from app.modules.guardians.public import revoke_account_pairings_async
from app.modules.location.public import (
    disconnect_deleted_account_async,
    erase_account_shares_async,
    notify_location_removed_async,
)
from app.modules.meetups.public import revoke_account_spots_async
from app.modules.rides.public import erase_account_rides_async
from app.modules.skateparks.public import erase_account_park_data_async
from app.modules.users.models import Profile, User


async def delete_account(
    request: Request,
    response: Response,
    principal: Principal,
    session: AsyncSession,
) -> dict[str, str]:
    """Erase the authenticated public account in one transaction."""
    user_id = principal.id
    session_id = getattr(request.state, "authenticated_session_id", None)
    if principal.is_superuser or not session_id:
        raise HTTPException(status_code=403, detail="Account deletion unavailable")

    try:
        # Acquire the existing account-owned mutation lock before the user-row
        # lock. Revalidate immutable identity and session after waiting.
        profile_lock = await session.execute(update(Profile).where(
            Profile.user_id == user_id,
        ).values(user_id=Profile.user_id))
        if profile_lock.rowcount != 1:
            raise HTTPException(status_code=401, detail="Account unavailable")
        locked = await session.execute(update(User).where(
            User.id == user_id,
            User.stable_id == principal.stable_id,
            User.is_active.is_(True),
            User.is_superuser.is_(False),
        ).values(id=User.id))
        if locked.rowcount != 1:
            raise HTTPException(status_code=401, detail="Account unavailable")
        current = await get_session_principal_async(SessionIdentity(user_id, session_id), session)
        if current is None or current.stable_id != principal.stable_id or current.is_superuser:
            raise HTTPException(status_code=401, detail="Account unavailable")
        await require_recent_account_auth_async(request, current, session)

        viewers = await erase_account_shares_async(session, user_id)
        await revoke_account_spots_async(session, user_id)
        await revoke_account_pairings_async(session, user_id)
        await erase_account_relationships_async(session, user_id)
        await erase_account_rides_async(session, user_id, principal.stable_id)
        # Profiles reference the most recent check-in. Remove that dependency
        # before deleting check-ins and other owned park data.
        await session.execute(delete(Profile).where(Profile.user_id == user_id))
        await erase_account_park_data_async(session, user_id)
        await erase_account_credentials_async(session, user_id)
        await session.execute(delete(User).where(
            User.id == user_id, User.stable_id == principal.stable_id,
        ))
        # Record the operation without retaining the deleted account's identity.
        await record_security_event_async(session, request, "account_deleted")
        await session.commit()
    except Exception:
        await session.rollback()
        raise

    clear_auth_cookie(response)
    response.headers["Cache-Control"] = "no-store"
    for viewer_id in viewers:
        await notify_location_removed_async(viewer_id, user_id)
    await disconnect_deleted_account_async(user_id)
    return {"message": "Account deleted"}
