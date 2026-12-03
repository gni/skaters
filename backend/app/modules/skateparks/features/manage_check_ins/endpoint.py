from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from app.modules.auth.public import Principal, get_async_principal
from app.modules.skateparks.contracts import CheckInPage
from app.modules.skateparks.features.manage_check_ins import handler
from app.shared.contracts import DatabaseID
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.get('/{park_id}/checkins', response_model=CheckInPage)
async def list_check_ins(park_id: DatabaseID, request: Request, principal: CurrentUser, session: AsyncRequestSession, limit: Annotated[int, Query(ge=1, le=50)] = 20, before: Annotated[str | None, Query(min_length=1, max_length=386)] = None):
    if any(len(request.query_params.getlist(key)) > 1 for key in ('limit', 'before')):
        raise HTTPException(status_code=400, detail='Duplicate query parameter')
    return await handler.list_check_ins(park_id, limit, before, principal, session)


@router.delete('/checkins/{check_in_uuid}', status_code=204, response_class=Response)
async def remove_check_in(check_in_uuid: UUID, request: Request, principal: CurrentUser, session: AsyncRequestSession) -> Response:
    await handler.remove_check_in(check_in_uuid, request, principal, session)
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})
