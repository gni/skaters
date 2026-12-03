from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

import app.modules.auth.public as security
import app.modules.skateparks.contracts as skateparks_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.users.features.logbook import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


def _require_single_logbook_parameters(request: Request) -> None:
    query = request.query_params
    if "before_visit" in query or "before_park" in query:
        raise HTTPException(
            status_code=422, detail="Reload the logbook to start again."
        )
    if any(len(query.getlist(key)) > 1 for key in ("limit", "before")):
        raise HTTPException(status_code=400, detail="Duplicate logbook query parameter")


@router.get("/me/logbook", response_model=list[skateparks_contracts.LogbookEntry])
async def get_user_logbook(
    response: Response,
    current_user: Annotated[security.Principal, Depends(security.get_async_principal)],
    session: AsyncRequestSession,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    before: Annotated[str | None, Query(min_length=1, max_length=386)] = None,
    _: None = Depends(_require_single_logbook_parameters),
):
    return await _handler.get_user_logbook(response, current_user, session, limit, before, _)
