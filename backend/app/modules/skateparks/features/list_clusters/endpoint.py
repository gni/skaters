from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request, Response

from app.modules.skateparks.contracts import RegionalParkCluster
from app.modules.skateparks.features.list_clusters.handler import list_clusters
from app.shared.db.async_dependencies import AsyncRequestSession

router = APIRouter()


@router.get('/clusters', response_model=list[RegionalParkCluster])
async def regional_park_clusters(
    request: Request,
    response: Response,
    session: AsyncRequestSession,
    south: Annotated[float, Query(ge=-90, le=90)],
    west: Annotated[float, Query(ge=-180, le=180)],
    north: Annotated[float, Query(ge=-90, le=90)],
    east: Annotated[float, Query(ge=-180, le=180)],
    zoom: Annotated[int, Query(ge=0, le=8)],
):
    expected = {'south', 'west', 'north', 'east', 'zoom'}
    keys = [key for key, _ in request.query_params.multi_items()]
    if set(keys) != expected or len(keys) != len(expected):
        raise HTTPException(status_code=400, detail='Invalid regional map query parameters')
    return await list_clusters(request, response, session, south, west, north, east, zoom)
