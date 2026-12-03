from typing import Annotated

from fastapi import APIRouter, Depends

import app.modules.rides.contracts as rides_contracts
import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.rides.features.get_ride import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.get("/{ride_id}", response_model=rides_contracts.FreeRide)
async def get_user_ride(
    ride_id: shared_contracts.DatabaseID,
    current_user: CurrentUser,
    session: AsyncRequestSession,
):
    return await _handler.get_user_ride(ride_id, current_user, session)
