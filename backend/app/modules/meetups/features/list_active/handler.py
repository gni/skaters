from datetime import UTC, datetime

from fastapi import HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.meetups import repo
from app.modules.meetups.support import ActiveSpot, CurrentUser, require_friend
from app.modules.skateparks.public import verified_park_matches_async


async def list_active_spots(
    current_user: CurrentUser,
    session: AsyncSession,
    response: Response,
) -> list[ActiveSpot]:
    response.headers["Cache-Control"] = "no-store"
    if current_user.is_youth:
        raise HTTPException(status_code=403, detail="Meetup pins require two eligible accounts.")

    user_id = current_user.id
    candidates = await repo.active_counterpart_ids(session, user_id, datetime.now(UTC))
    eligible: dict[int, str | None] = {}
    for friend_id in sorted(candidates):
        try:
            friend = await require_friend(current_user, friend_id, session)
        except HTTPException as error:
            if error.status_code != 403:
                raise
            continue
        eligible[friend_id] = friend.username

    if not eligible:
        return []

    pairs = [pair for friend_id in eligible for pair in ((user_id, friend_id), (friend_id, user_id))]
    rows = list(await repo.visible_spots(session, pairs, datetime.now(UTC)))
    parks = await verified_park_matches_async(session, {(row.latitude, row.longitude) for row in rows})
    return [
        ActiveSpot(
            owner_id=row.owner_id,
            friend_id=counterpart,
            friend_username=eligible[counterpart],
            latitude=row.latitude,
            longitude=row.longitude,
            expires_at=row.expires_at.replace(tzinfo=UTC),
            skatepark_id=park_id,
            skatepark_name=park_name,
        )
        for row in rows
        for park_id, park_name in [parks.get((row.latitude, row.longitude)) or (None, None)]
        for counterpart in [row.friend_id if row.owner_id == user_id else row.owner_id]
        if counterpart in eligible
    ]
