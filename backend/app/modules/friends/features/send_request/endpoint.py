from typing import Annotated

from fastapi import APIRouter, Depends, status

import app.modules.friends.contracts as friends_contracts
import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.friends.features.send_request import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute
from app.shared.security.rate_limit import auth_attempt_budget

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]
_FRIEND_REQUEST_ATTEMPTS = auth_attempt_budget(
    "friends:request-user", attempts=10, seconds=600
)
_MAX_PENDING_OUTGOING = 25


@router.post(
    "/request",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=shared_contracts.MessageResponse,
)
async def send_friend_request(
    payload: friends_contracts.FriendRequest, current_user: CurrentUser, session: AsyncRequestSession
):
    return await _handler.send_friend_request(payload, current_user, session)
