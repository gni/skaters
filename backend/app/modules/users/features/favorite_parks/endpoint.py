from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

import app.modules.auth.public as security
import app.modules.skateparks.contracts as skateparks_contracts
import app.shared.contracts as shared_contracts
from app.modules.users.features.favorite_parks import handler as _handler
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute
from app.shared.http.query_params import require_unique_query_params

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[security.Principal, Depends(security.get_async_principal)]


@router.get(
    "/me/favorite-parks",
    dependencies=[Depends(require_unique_query_params("limit", "after"))],
    response_model=list[skateparks_contracts.Skatepark],
)
async def get_favorite_parks(
    response: Response,
    current_user: CurrentUser,
    session: AsyncRequestSession,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    after: Annotated[str | None, Query(min_length=1, max_length=386)] = None,
):
    return await _handler.get_favorite_parks(response, current_user, session, limit, after)


@router.put("/me/favorite-parks/{park_id}", response_model=skateparks_contracts.Skatepark)
async def save_favorite_park(
    park_id: shared_contracts.DatabaseID,
    current_user: CurrentUser,
    session: AsyncRequestSession,
):
    return await _handler.save_favorite_park(park_id, current_user, session)


@router.delete("/me/favorite-parks/{park_id}", status_code=204, response_class=Response)
async def remove_favorite_park(
    park_id: shared_contracts.DatabaseID,
    current_user: CurrentUser,
    session: AsyncRequestSession,
):
    return await _handler.remove_favorite_park(park_id, current_user, session)
