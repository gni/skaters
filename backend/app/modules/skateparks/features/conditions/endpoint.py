from typing import Annotated

from fastapi import APIRouter, Depends

from app.modules.auth.public import Principal, get_async_principal
from app.modules.skateparks import contracts
from app.modules.skateparks.features.conditions.handler import get_conditions, submit_conditions
from app.shared.contracts import DatabaseID
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute


router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.get('/{park_id}/conditions', response_model=contracts.ParkConditions)
async def read_park_conditions(park_id: DatabaseID, current_user: CurrentUser, session: AsyncRequestSession):
    return await get_conditions(park_id, session)


@router.post('/{park_id}/conditions', response_model=contracts.ParkConditions)
async def report_park_conditions(park_id: DatabaseID, payload: contracts.ParkConditionCreate, current_user: CurrentUser, session: AsyncRequestSession):
    return await submit_conditions(park_id, payload, current_user.id, session)
