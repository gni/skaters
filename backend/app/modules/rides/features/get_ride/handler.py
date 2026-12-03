from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.rides.contracts as rides_contracts
import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.rides.ownership import require_active_owner
from app.modules.rides.repo import FreeRideRepository


async def get_user_ride(
    ride_id: shared_contracts.DatabaseID, current_user: Principal, session: AsyncSession
) -> rides_contracts.FreeRide:
    await require_active_owner(session, current_user)
    ride = await FreeRideRepository(session).get_for_user(ride_id, current_user.stable_id)
    if ride is None:
        raise HTTPException(status_code=404, detail="Ride not found")
    return rides_contracts.FreeRide.model_validate(ride)
