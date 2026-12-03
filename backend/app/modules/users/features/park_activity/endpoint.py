from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import Field

import app.modules.auth.public as security
import app.modules.skateparks.contracts as skateparks_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.users.features.park_activity import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/me/park-activity", response_model=skateparks_contracts.ParkActivity)
async def get_park_activity(
    current_user: Annotated[security.Principal, Depends(security.get_async_principal)],
    session: AsyncRequestSession,
    park_id: Annotated[
        list[Annotated[int, Field(gt=0, le=2**63 - 1)]],
        Query(min_length=1, max_length=100),
    ],
):
    return await _handler.get_park_activity(current_user, session, park_id)
