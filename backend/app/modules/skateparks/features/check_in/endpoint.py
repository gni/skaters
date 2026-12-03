from typing import Annotated

from fastapi import APIRouter, Depends, Request

import app.modules.skateparks.contracts as skateparks_contracts
import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.skateparks.features.check_in.handler import check_in
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.post("/{park_id}/checkin", response_model=skateparks_contracts.CheckIn)
async def check_in_to_park(park_id: shared_contracts.DatabaseID, checkin_data: skateparks_contracts.CheckInCreate, request: Request, current_user: CurrentUser, session: AsyncRequestSession):
    return await check_in(park_id, checkin_data, current_user, session, request)
