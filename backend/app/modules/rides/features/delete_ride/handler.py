from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.rides.ownership import lock_ride_owner
from app.modules.rides.repo import FreeRideRepository


async def delete_ride(ride_id: int, request: Request, principal: Principal, session: AsyncSession) -> None:
    try:
        await lock_ride_owner(request, session, principal)
        repository = FreeRideRepository(session)
        ride = await repository.get_owned_summary(ride_id, principal.stable_id)
        if ride is None:
            raise HTTPException(status_code=404, detail='Ride not found')
        await repository.delete_owned(ride)
        await session.commit()
    except Exception:
        await session.rollback()
        raise
