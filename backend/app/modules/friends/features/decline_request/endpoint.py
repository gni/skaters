from typing import Annotated

from fastapi import APIRouter, Depends, Response

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.friends.features.decline_request import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.delete("/request/{request_id}", status_code=204, response_class=Response)
async def decline_friend_request(
    request_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncRequestSession
):
    return await _handler.decline_friend_request(request_id, current_user, session)
