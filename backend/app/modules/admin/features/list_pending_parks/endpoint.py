from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

import app.modules.skateparks.contracts as skateparks_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.admin.features.list_pending_parks import handler as _handler
from app.modules.auth.public import Principal, get_async_admin_principal
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/skateparks/pending", response_model=list[skateparks_contracts.Skatepark])
async def get_pending_skateparks(
    response: Response,
    admin: Annotated[Principal, Depends(get_async_admin_principal)],
    session: AsyncRequestSession,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    before: Annotated[str | None, Query(min_length=1, max_length=386)] = None,
):
    return await _handler.get_pending_skateparks(response, admin, session, limit, before)
