from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.friends.public import lock_pair_async
from app.modules.location.public import (
    SharePrecondition,
    advance_revision_async,
    require_revision_async,
)
from app.modules.meetups import repo
from app.modules.meetups.support import (
    CurrentUser,
    Spot,
    SpotProposal,
    require_friend,
)


async def set_spot(
    friend_id: shared_contracts.DatabaseID,
    position: SpotProposal,
    current_user: CurrentUser,
    session: AsyncSession,
    revision: SharePrecondition = None,
):
    await lock_pair_async(session, current_user.id, friend_id)
    await require_friend(current_user, friend_id, session)
    await require_revision_async(session, current_user.id, friend_id, "meetup", revision)
    now = datetime.now(UTC)
    latitude, longitude = position.latitude, position.longitude
    expires_at = now + timedelta(hours=1)
    if position.accept_pin_expires_at is not None:
        peer = await repo.get_spot(session, friend_id, current_user.id)
        if peer is None:
            raise HTTPException(status_code=409, detail="The meetup proposal is no longer available.")
        expiry = peer.expires_at.replace(tzinfo=UTC) if peer.expires_at.tzinfo is None else peer.expires_at
        if expiry <= now or expiry != position.accept_pin_expires_at or (peer.latitude, peer.longitude) != (latitude, longitude):
            raise HTTPException(status_code=409, detail="The meetup proposal changed. Review it again before accepting.")
        latitude, longitude = peer.latitude, peer.longitude
        expires_at = expiry
    await repo.remove_expired_spot(session, current_user.id, friend_id, now)
    spot = await repo.get_spot(session, current_user.id, friend_id)
    await advance_revision_async(session, current_user.id, friend_id, "meetup")
    if spot is None:
        spot = Spot(owner_id=current_user.id, friend_id=friend_id)
        await repo.add_spot(session, spot)
    spot.latitude, spot.longitude = latitude, longitude
    spot.expires_at = expires_at
    await session.commit()
