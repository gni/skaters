"""Bounded regional aggregation of the public, active park catalogue."""

from math import ceil, isfinite

from fastapi import HTTPException, Request, Response
from sqlalchemy import Integer, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.skateparks.contracts import RegionalParkCluster
from app.modules.skateparks.models import Skatepark, SkateparkStatus
from app.shared.http.client_ip import request_rate_limit_key
from app.shared.security.rate_limit import auth_attempt_budget

_CLUSTER_ATTEMPTS = auth_attempt_budget('skateparks:clusters-ip', attempts=60, seconds=60)
MAX_CLUSTERS = 256


def cluster_grid_size(south: float, west: float, north: float, east: float, zoom: int) -> float:
    if not all(isfinite(value) for value in (south, west, north, east)) or not (-90 <= south < north <= 90 and -180 <= west <= 180 and -180 <= east <= 180 and 0 <= zoom <= 8):
        raise HTTPException(status_code=422, detail='Invalid regional map bounds')
    width = east - west if east >= west else 360 - west + east
    if width <= 0:
        raise HTTPException(status_code=422, detail='Invalid regional map bounds')
    height = north - south
    # Globally anchored cells, coarsened for unusually large viewports.
    # The extra two cells per axis account for partial cells and dateline splits.
    size = 360 / (2 ** (zoom + 2))
    while (ceil(height / size) + 2) * (ceil(width / size) + 3) > MAX_CLUSTERS:
        size *= 2
    return size


async def list_clusters(request: Request, response: Response, session: AsyncSession, south: float, west: float, north: float, east: float, zoom: int) -> list[RegionalParkCluster]:
    await run_in_threadpool(_CLUSTER_ATTEMPTS.check, request_rate_limit_key(request))
    size = cluster_grid_size(south, west, north, east, zoom)
    park = Skatepark
    # Floor before casting: PostgreSQL rounds direct float-to-integer casts.
    # Values are nonnegative, so each bin is an ordinary geographic grid cell.
    lat_bin = cast(func.floor((park.latitude + 90.0) / size), Integer)
    lon_bin = cast(func.floor((park.longitude + 180.0) / size), Integer)
    longitude_filter = park.longitude.between(west, east) if west <= east else or_(park.longitude >= west, park.longitude <= east)
    statement = select(
        lat_bin.label('lat_bin'), lon_bin.label('lon_bin'),
        func.avg(park.latitude).label('latitude'), func.avg(park.longitude).label('longitude'),
        func.count().label('count'),
    ).where(
        park.status == SkateparkStatus.verified,
        park.listing_state == 'active',
        park.latitude.between(south, north),
        longitude_filter,
    ).group_by(lat_bin, lon_bin).order_by(lat_bin, lon_bin).limit(MAX_CLUSTERS + 1)
    rows = (await session.execute(statement)).all()
    if len(rows) > MAX_CLUSTERS:
        raise HTTPException(status_code=503, detail='Regional park overview unavailable')
    response.headers['Cache-Control'] = 'public, max-age=60'
    return [RegionalParkCluster(id=f'{size:g}:{row.lat_bin}:{row.lon_bin}', latitude=row.latitude, longitude=row.longitude, count=row.count) for row in rows]
