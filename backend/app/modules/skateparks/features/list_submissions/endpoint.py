from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from app.modules.auth.public import Principal, get_async_principal
from app.modules.skateparks.contracts import Skatepark
from app.modules.skateparks.features.list_submissions import handler
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute
from app.shared.http.query_params import require_unique_query_params

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.get(
    "/my-submissions",
    dependencies=[Depends(require_unique_query_params("limit", "before"))],
    response_model=list[Skatepark],
)
async def get_my_submissions(
    response: Response,
    current_user: CurrentUser,
    session: AsyncRequestSession,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    before: Annotated[str | None, Query(min_length=1, max_length=386)] = None,
):
    return await handler.get_my_submissions(response, current_user, session, limit, before)
