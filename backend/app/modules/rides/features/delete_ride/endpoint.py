from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.modules.auth.public import Principal, get_async_principal
from app.modules.rides.features.delete_ride import handler
from app.shared.contracts import DatabaseID
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.delete('/{ride_id}', status_code=204, response_class=Response)
async def delete_ride(ride_id: DatabaseID, request: Request, principal: Annotated[Principal, Depends(get_async_principal)], session: AsyncRequestSession) -> Response:
    await handler.delete_ride(ride_id, request, principal, session)
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})
