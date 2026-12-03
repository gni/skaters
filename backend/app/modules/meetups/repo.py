from datetime import datetime

from fastapi import HTTPException
from sqlalchemy import case, delete, or_, select, tuple_
from sqlalchemy.engine import ScalarResult
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.meetups.models import MeetupSpot
from app.modules.users.public import get_account_uuids_async


async def active_counterpart_ids(
    session: AsyncSession, user_id: int, now: datetime
) -> set[int]:
    counterpart = case(
        (MeetupSpot.owner_id == user_id, MeetupSpot.friend_id),
        else_=MeetupSpot.owner_id,
    )
    rows = await session.scalars(
        select(counterpart).where(
            or_(MeetupSpot.owner_id == user_id, MeetupSpot.friend_id == user_id),
            MeetupSpot.expires_at > now,
            MeetupSpot.owner_id != MeetupSpot.friend_id,
        ).distinct()
    )
    return set(rows)


async def visible_spots(
    session: AsyncSession, pairs: list[tuple[int, int]], now: datetime
) -> ScalarResult[MeetupSpot]:
    identities = await get_account_uuids_async(session, {account_id for pair in pairs for account_id in pair})
    stable_pairs = [
        (owner_id, friend_id, identities[owner_id], identities[friend_id])
        for owner_id, friend_id in pairs
        if owner_id in identities and friend_id in identities
    ]
    return await session.scalars(
        select(MeetupSpot).where(
            tuple_(MeetupSpot.owner_id, MeetupSpot.friend_id, MeetupSpot.owner_uuid, MeetupSpot.friend_uuid).in_(stable_pairs),
            MeetupSpot.expires_at > now,
        )
    )


async def remove_spot(session: AsyncSession, owner_id: int, friend_id: int) -> None:
    await session.execute(
        delete(MeetupSpot).where(
            MeetupSpot.owner_id == owner_id, MeetupSpot.friend_id == friend_id
        )
    )


async def remove_expired_spot(
    session: AsyncSession, owner_id: int, friend_id: int, now: datetime
) -> None:
    await session.execute(
        delete(MeetupSpot).where(
            MeetupSpot.owner_id == owner_id,
            MeetupSpot.friend_id == friend_id,
            MeetupSpot.expires_at <= now,
        )
    )


async def get_spot(
    session: AsyncSession, owner_id: int, friend_id: int
) -> MeetupSpot | None:
    spot = await session.get(MeetupSpot, (owner_id, friend_id))
    if spot is None:
        return None
    identities = await get_account_uuids_async(session, {owner_id, friend_id})
    if (owner_id not in identities or friend_id not in identities
        or spot.owner_uuid != identities[owner_id]
        or spot.friend_uuid != identities[friend_id]):
        raise HTTPException(status_code=503, detail="Meetup ownership unavailable")
    return spot


async def add_spot(session: AsyncSession, spot: MeetupSpot) -> None:
    identities = await get_account_uuids_async(session, {spot.owner_id, spot.friend_id})
    if spot.owner_id not in identities or spot.friend_id not in identities:
        raise HTTPException(status_code=404, detail="User not found")
    spot.owner_uuid = identities[spot.owner_id]
    spot.friend_uuid = identities[spot.friend_id]
    session.add(spot)
