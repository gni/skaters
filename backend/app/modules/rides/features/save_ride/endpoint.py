from typing import Annotated

from fastapi import APIRouter, Depends, Request

import app.modules.rides.contracts as rides_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.rides.features.save_ride.handler import save_ride
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.post("", response_model=rides_contracts.SavedFreeRide, status_code=201)
async def save_new_ride(
    ride_in: rides_contracts.FreeRideCreate,
    request: Request,
    current_user: CurrentUser,
    session: AsyncRequestSession,
):
    return await save_ride(ride_in, current_user, session, request)
