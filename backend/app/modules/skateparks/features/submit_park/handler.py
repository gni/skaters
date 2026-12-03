from datetime import UTC, datetime
from fastapi import HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.modules.skateparks.contracts as skateparks_contracts
from app.modules.auth.public import Principal
from app.modules.skateparks import repo
from app.modules.skateparks.geo import distance_km
from app.modules.users.public import lock_park_profile_async
from app.shared.security.rate_limit import auth_attempt_budget
from app.shared.time import as_utc

_PARK_SUBMISSION_ATTEMPTS = auth_attempt_budget(
    "skateparks:submit-user", attempts=6, seconds=900
)


async def create_new_skatepark(
    park: skateparks_contracts.SkateparkCreate, current_user: Principal, session: AsyncSession
):
    if park.website_url.strip():
        return Response(status_code=204)
    await run_in_threadpool(_PARK_SUBMISSION_ATTEMPTS.check, current_user.id)
    profile = await lock_park_profile_async(session, current_user.id)
    owner_uuid = await repo.require_owner_uuid_async(session, current_user.id)
    if owner_uuid != current_user.stable_id:
        raise HTTPException(status_code=401, detail="Account unavailable")
    parks = repo.AsyncSkateparkRepository(session)
    now = datetime.now(UTC)
    if (
        profile.last_submission_timestamp
        and as_utc(profile.last_submission_timestamp).date() == now.date()
        and (profile.submission_count_today or 0) >= 3
    ):
        raise HTTPException(status_code=429, detail="Daily submission limit reached")
    if await parks.has_pending_submission_limit(owner_uuid, 10):
        raise HTTPException(
            status_code=409,
            detail="You have too many skatepark submissions awaiting review",
        )
    # Serialize submission duplicate checks with inserts across all accounts.
    # A transaction-scoped PostgreSQL advisory lock releases on commit/rollback.

    await repo.lock_park_submission(session)
    for candidate in await parks.duplicate_candidates(park.latitude, park.longitude):
        distance = distance_km(
            park.latitude, park.longitude, candidate.latitude, candidate.longitude
        )
        same_name = " ".join(candidate.name.split()).casefold() == park.name.casefold()
        if distance <= 0.02 or (same_name and distance <= 0.1):
            raise HTTPException(
                status_code=409,
                detail="A park already exists or is awaiting review at this location",
            )
    result = skateparks_contracts.Skatepark.model_validate(
        await parks.create(park, current_user.id, owner_uuid, now=now)
    )
    await session.commit()
    return result
