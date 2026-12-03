from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.modules.auth.public import Principal, get_async_principal
from app.modules.users.contracts import DeleteAccountInput
from app.modules.users.features.delete_account import handler
from app.shared.contracts import MessageResponse
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post("/me/delete", response_model=MessageResponse)
async def delete_current_account(
    payload: DeleteAccountInput,
    request: Request,
    response: Response,
    current_user: Annotated[Principal, Depends(get_async_principal)],
    session: AsyncRequestSession,
):
    return await handler.delete_account(request, response, current_user, session)
