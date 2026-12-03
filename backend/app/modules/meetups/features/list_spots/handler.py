from datetime import UTC, datetime

from fastapi import Response
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.meetups import repo
from app.modules.skateparks.public import verified_park_matches_async
from app.modules.meetups.support import (
    CurrentUser,
    VisibleSpot,
    require_friend,
)


async def list_spots(
    friend_id: shared_contracts.DatabaseID,
    current_user: CurrentUser,
    session: AsyncSession,
    response: Response,
):
    await require_friend(current_user, friend_id, session)
    response.headers["Cache-Control"] = "no-store"
    pairs = [(current_user.id, friend_id), (friend_id, current_user.id)]
    rows = list(await repo.visible_spots(session, pairs, datetime.now(UTC)))
    parks = await verified_park_matches_async(session, {(row.latitude, row.longitude) for row in rows})
    return [
        VisibleSpot(
            owner_id=row.owner_id,
            latitude=row.latitude,
            longitude=row.longitude,
            expires_at=row.expires_at.replace(tzinfo=UTC),
            skatepark_id=park_id,
            skatepark_name=park_name,
        )
        for row in rows
        for park_id, park_name in [parks.get((row.latitude, row.longitude)) or (None, None)]
    ]
