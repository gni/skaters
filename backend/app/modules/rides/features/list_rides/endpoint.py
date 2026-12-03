from typing import Annotated

from fastapi import APIRouter, Depends, Query

import app.modules.rides.contracts as rides_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.rides.features.list_rides import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute
from app.shared.http.query_params import require_unique_query_params

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.get(
    "",
    dependencies=[Depends(require_unique_query_params("limit", "before"))],
    response_model=rides_contracts.FreeRidePage,
)
async def get_user_rides(
    current_user: CurrentUser,
    session: AsyncRequestSession,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    before: Annotated[str | None, Query(min_length=1, max_length=386)] = None,
):
    return await _handler.get_user_rides(current_user, session, limit, before)
