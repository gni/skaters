from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request

from app.modules.skateparks.contracts import Skatepark
from app.modules.skateparks.features.search_parks import handler
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.query_params import require_unique_query_params

router = APIRouter()


@router.get('/search', response_model=list[Skatepark], dependencies=[Depends(require_unique_query_params('q', 'limit'))])
async def search_parks(
    request: Request,
    session: AsyncRequestSession,
    q: Annotated[str, Query(min_length=2, max_length=200)],
    limit: Annotated[int, Query(ge=1, le=20)] = 20,
) -> list[Skatepark]:
    return await handler.search_parks(request, session, q, limit)
