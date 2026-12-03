from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.modules.auth.contracts import Reauthenticate
from app.modules.auth.public import Principal, get_async_principal
from app.modules.auth.features.reauthenticate import handler
from app.shared.contracts import MessageResponse
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post("/reauthenticate", response_model=MessageResponse)
async def reauthenticate(
    request: Request,
    response: Response,
    payload: Reauthenticate,
    principal: Annotated[Principal, Depends(get_async_principal)],
    session: AsyncRequestSession,
):
    response.headers["Cache-Control"] = "no-store"
    return await handler.reauthenticate(request, payload, principal, session)
