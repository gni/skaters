from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.guardians.contracts import (
    CheckInInput,
    SharedCheckIn,
)
from app.modules.guardians.dependencies import CurrentUser, lock_link
from app.modules.skateparks.public import get_owned_check_in_async
from app.modules.users.public import get_account_async, get_account_uuids_async
from app.shared.time import as_utc as utc

PAIRING_WINDOW = timedelta(minutes=15)


async def share_check_in(payload: CheckInInput, current_user: CurrentUser, session: AsyncSession):
    if not current_user.is_youth:
        raise HTTPException(
            status_code=403, detail="Only the skater can share a check-in"
        )
    row = await lock_link(session, current_user.id)
    guardian = (
        await get_account_async(session, row.guardian_id) if row and row.confirmed else None
    )
    identities = await get_account_uuids_async(session, {current_user.id, payload.guardian_id})
    if (
        not guardian
        or not guardian.is_active
        or guardian.is_youth
        or guardian.id != payload.guardian_id
        or current_user.id not in identities
        or payload.guardian_id not in identities
        or row.skater_uuid != identities[current_user.id]
        or row.guardian_uuid != identities[payload.guardian_id]
    ):
        raise HTTPException(
            status_code=409,
            detail="Guardian changed or unavailable. Check your link and try again",
        )
    check_in = await get_owned_check_in_async(session, current_user.id, payload.check_in_id)
    now = datetime.now(UTC)
    if not check_in or utc(check_in.timestamp) <= now - PAIRING_WINDOW:
        raise HTTPException(status_code=404, detail="Recent check-in not found")
    row.shared_check_in_id = check_in.id
    row.shared_check_in_uuid = check_in.stable_id
    result = SharedCheckIn(
        park_name=check_in.park_name, checked_in_at=utc(check_in.timestamp)
    )
    await session.commit()
    return result
