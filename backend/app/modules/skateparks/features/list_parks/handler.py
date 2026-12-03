from typing import Annotated

from fastapi import HTTPException, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.shared.contracts as shared_contracts
import app.modules.skateparks.contracts as skateparks_contracts
from app.modules.skateparks import repo
from app.shared.http.client_ip import request_rate_limit_key
from app.shared.security.rate_limit import auth_attempt_budget

MAX_MAP_LATITUDE_SPAN = 5.0
MAX_MAP_LONGITUDE_SPAN = 10.0
_MAP_QUERY_ATTEMPTS = auth_attempt_budget("skateparks:map-ip", attempts=60, seconds=60)


async def get_skateparks(
    request: Request,
    session: AsyncSession,
    south: Annotated[float | None, Query(ge=-90, le=90)] = None,
    west: Annotated[float | None, Query(ge=-180, le=180)] = None,
    north: Annotated[float | None, Query(ge=-90, le=90)] = None,
    east: Annotated[float | None, Query(ge=-180, le=180)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    before: Annotated[int | None, Query(gt=0, le=2**63 - 1)] = None,
    country_code: Annotated[shared_contracts.CountryCode | None, Query()] = None,
):
    await run_in_threadpool(_MAP_QUERY_ATTEMPTS.check, request_rate_limit_key(request))
    if south is None or west is None or north is None or east is None:
        raise HTTPException(status_code=422, detail="All four map bounds are required")
    latitude_span = north - south
    longitude_span = east - west if west <= east else 360.0 - west + east
    if (
        not 0 < latitude_span <= MAX_MAP_LATITUDE_SPAN
        or not 0 < longitude_span <= MAX_MAP_LONGITUDE_SPAN
    ):
        raise HTTPException(status_code=422, detail="Zoom in to load skateparks")
    bounds = (south, west, north, east)
    parks = await repo.AsyncSkateparkRepository(session).get_verified(
        limit, before, bounds, country_code
    )
    return [skateparks_contracts.Skatepark.model_validate(park) for park in parks]
