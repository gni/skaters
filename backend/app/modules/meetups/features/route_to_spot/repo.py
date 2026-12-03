from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.meetups.support import Spot
from app.modules.users.public import get_account_uuids_async


async def read_pin(
    session: AsyncSession, owner_id: int, recipient_id: int, now: datetime
):
    identities = await get_account_uuids_async(session, {owner_id, recipient_id})
    if owner_id not in identities or recipient_id not in identities:
        return None
    result = await session.execute(
        select(Spot.latitude, Spot.longitude, Spot.expires_at).where(
            Spot.owner_id == owner_id,
            Spot.owner_uuid == identities[owner_id],
            Spot.friend_id == recipient_id,
            Spot.friend_uuid == identities[recipient_id],
            Spot.expires_at > now,
        )
    )
    return result.one_or_none()
