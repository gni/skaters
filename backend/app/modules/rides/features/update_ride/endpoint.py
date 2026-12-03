from typing import Annotated

from fastapi import APIRouter, Depends, Request

from app.modules.auth.public import Principal, get_async_principal
from app.modules.rides.contracts import FreeRideSummary, FreeRideUpdate
from app.modules.rides.features.update_ride import handler
from app.shared.contracts import DatabaseID
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.patch('/{ride_id}', response_model=FreeRideSummary)
async def update_ride(ride_id: DatabaseID, payload: FreeRideUpdate, request: Request, principal: Annotated[Principal, Depends(get_async_principal)], session: AsyncRequestSession):
    return await handler.update_ride(ride_id, payload, request, principal, session)
