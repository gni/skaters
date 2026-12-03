from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.shared.contracts as shared_contracts
from app.integrations.routing import (
    ParkRouteRequest,
    calculate_route,
    check_route_budget,
)
from app.modules.auth.public import Principal
from app.modules.skateparks import models, repo


async def route_to_park(
    park_id: shared_contracts.DatabaseID,
    payload: ParkRouteRequest,
    current_user: Principal,
    session: AsyncSession,
):
    park = await repo.AsyncSkateparkRepository(session).get(park_id)
    if park is None or park.status != models.SkateparkStatus.verified:
        raise HTTPException(status_code=404, detail="Skatepark not found")
    if park.listing_state != 'active':
        raise HTTPException(status_code=409, detail='This park is closed or marked as a duplicate')
    latitude, longitude = park.latitude, park.longitude
    await session.rollback()
    await run_in_threadpool(check_route_budget, current_user.id)
    return await run_in_threadpool(
        calculate_route,
        payload,
        latitude,
        longitude,
        long_trip_detail="This trip is too long for in-map directions. Try Google Maps.",
    )
