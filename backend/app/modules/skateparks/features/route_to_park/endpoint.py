from typing import Annotated

from fastapi import APIRouter, Depends

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.integrations.routing import (
    ParkRoute,
    ParkRouteRequest,
)
from app.modules.auth.public import Principal, get_async_principal
from app.modules.skateparks.features.route_to_park import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.post("/{park_id}/route", response_model=ParkRoute)
async def route_to_park(
    park_id: shared_contracts.DatabaseID,
    payload: ParkRouteRequest,
    current_user: CurrentUser,
    session: AsyncRequestSession,
):
    return await _handler.route_to_park(park_id, payload, current_user, session)
