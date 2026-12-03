from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

import app.modules.skateparks.contracts as skateparks_contracts
import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.skateparks.features.list_parks import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute
from app.shared.http.query_params import require_unique_query_params
from app.shared.security.rate_limit import auth_attempt_budget

router = APIRouter(route_class=JSONBodyRoute)
MAX_MAP_LATITUDE_SPAN = 5.0
MAX_MAP_LONGITUDE_SPAN = 10.0
_MAP_QUERY_ATTEMPTS = auth_attempt_budget("skateparks:map-ip", attempts=60, seconds=60)


@router.get(
    "",
    dependencies=[
        Depends(
            require_unique_query_params(
                "south", "west", "north", "east", "limit", "before", "country_code"
            )
        )
    ],
    response_model=list[skateparks_contracts.Skatepark],
    include_in_schema=False,
)
@router.get(
    "/",
    dependencies=[
        Depends(
            require_unique_query_params(
                "south", "west", "north", "east", "limit", "before", "country_code"
            )
        )
    ],
    response_model=list[skateparks_contracts.Skatepark],
)
async def get_skateparks(
    request: Request,
    session: AsyncRequestSession,
    south: Annotated[float | None, Query(ge=-90, le=90)] = None,
    west: Annotated[float | None, Query(ge=-180, le=180)] = None,
    north: Annotated[float | None, Query(ge=-90, le=90)] = None,
    east: Annotated[float | None, Query(ge=-180, le=180)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    before: Annotated[int | None, Query(gt=0, le=2**63 - 1)] = None,
    country_code: Annotated[shared_contracts.CountryCode | None, Query()] = None,
):
    return await _handler.get_skateparks(request, session, south, west, north, east, limit, before, country_code)
