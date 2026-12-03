from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.modules.rides.contracts as rides_contracts
from app.modules.auth.public import Principal
from app.modules.rides.ownership import lock_ride_owner
from app.modules.rides.repo import FreeRideRepository
from app.shared.security.rate_limit import auth_attempt_budget

_RIDE_UPLOAD_ATTEMPTS = auth_attempt_budget('rides:upload-user', attempts=12, seconds=60)
MAX_SAVED_RIDES_PER_ACCOUNT = 250


async def save_ride(
    ride_in: rides_contracts.FreeRideCreate, current_user: Principal, session: AsyncSession, request: Request
) -> rides_contracts.SavedFreeRide:
    repository = FreeRideRepository(session)
    owner_uuid = current_user.stable_id
    retry_key = str(ride_in.client_ride_id) if ride_in.client_ride_id is not None else None
    try:
        await lock_ride_owner(request, session, current_user)
        if retry_key is not None:
            if await repository.has_deleted_key(owner_uuid, retry_key):
                raise HTTPException(status_code=409, detail='This ride was deleted. Discard its remaining local draft.')
            existing = await repository.get_by_client_id(owner_uuid, retry_key)
            if existing is not None:
                result = rides_contracts.SavedFreeRide.model_validate(existing)
                await session.commit()
                return result
        await run_in_threadpool(_RIDE_UPLOAD_ATTEMPTS.check, current_user.id)
        if await repository.has_reached_limit(owner_uuid, MAX_SAVED_RIDES_PER_ACCOUNT):
            raise HTTPException(status_code=409, detail='This account has reached its saved ride limit.')
        result = rides_contracts.SavedFreeRide.model_validate(
            await repository.create(ride_in, current_user.id, owner_uuid)
        )
        await session.commit()
        return result
    except Exception:
        await session.rollback()
        raise
