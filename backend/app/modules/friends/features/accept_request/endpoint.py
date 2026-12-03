from typing import Annotated

from fastapi import APIRouter, Depends

import app.modules.friends.contracts as friends_contracts
import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.friends.features.accept_request import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.put("/accept/{request_id}", response_model=friends_contracts.Friendship)
async def accept_friend_request(
    request_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncRequestSession
):
    return await _handler.accept_friend_request(request_id, current_user, session)
