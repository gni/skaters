from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.skateparks.contracts as skateparks_contracts
from app.modules.skateparks import models, repo
from app.modules.skateparks.geo import distance_km
from app.modules.auth.public import Principal
from app.modules.skateparks.check_in_ownership import lock_check_in_owner
from app.shared.time import as_utc

MAX_CHECKIN_DISTANCE_KM = 0.15
MAX_LOCATION_ACCURACY_M = 150
IMPOSSIBLE_TRAVEL_SPEED_KMPH = 300


async def check_in(park_id: int, checkin_data: skateparks_contracts.CheckInCreate, principal: Principal, session: AsyncSession, request: Request):
    user_id = principal.id
    if checkin_data.accuracy > MAX_LOCATION_ACCURACY_M:
        raise HTTPException(
            status_code=400,
            detail="Your GPS reading is not accurate enough to check in. Move to an open area and try again.",
        )
    profile = await lock_check_in_owner(request, session, principal)
    owner_uuid = principal.stable_id
    parks = repo.AsyncSkateparkRepository(session)
    park = await parks.get_verified_for_check_in(park_id)
    if park is None:
        raise HTTPException(status_code=404, detail="Verified skatepark not found")
    if park.listing_state != 'active':
        raise HTTPException(status_code=409, detail='This park is closed or marked as a duplicate')
    if distance_km(checkin_data.latitude, checkin_data.longitude, park.latitude, park.longitude) > MAX_CHECKIN_DISTANCE_KM:
        raise HTTPException(status_code=400, detail="You must be within 150 meters of the park to check in")
    now = datetime.now(UTC)
    if profile.check_in_cooldown_until is not None and as_utc(profile.check_in_cooldown_until) > now:
        raise HTTPException(status_code=429, detail='Wait at least 5 minutes after your last check-in before trying again.')
    if (profile.last_check_in_id is None) != (profile.last_check_in_uuid is None):
        raise HTTPException(status_code=503, detail="Check-in history unavailable")
    last = (
        await repo.get_check_in_async(session, owner_uuid, profile.last_check_in_uuid)
        if profile.last_check_in_uuid is not None else None
    )
    if profile.last_check_in_uuid is not None and (
        last is None or last.id != profile.last_check_in_id
    ):
        raise HTTPException(status_code=503, detail="Check-in history unavailable")
    if last is not None and last.timestamp is not None:
        elapsed = now - as_utc(last.timestamp)
        if elapsed < timedelta(minutes=5):
            raise HTTPException(status_code=429, detail="Wait at least 5 minutes after your last check-in before trying again.")
        if last.skatepark is not None:
            distance = distance_km(last.skatepark.latitude, last.skatepark.longitude, park.latitude, park.longitude)
            if distance > max(1, elapsed.total_seconds() / 3600 * IMPOSSIBLE_TRAVEL_SPEED_KMPH):
                raise HTTPException(status_code=400, detail="This park is too far from your last check-in for the time that has passed. Try again later.")
    check_in = await parks.create_check_in(user_id, owner_uuid, park, now)
    result = skateparks_contracts.CheckIn.model_validate(check_in)
    await session.commit()
    return result
