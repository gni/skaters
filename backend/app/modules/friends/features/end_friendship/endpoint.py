from typing import Annotated

from fastapi import APIRouter, Depends, Response

import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal, get_async_principal
from app.modules.friends.features.end_friendship import handler
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.delete("/request/{request_id}/cancel", status_code=204, response_class=Response)
async def cancel_friend_request(
    request_id: shared_contracts.DatabaseID,
    current_user: CurrentUser,
    session: AsyncRequestSession,
) -> None:
    await handler.cancel_friend_request(request_id, current_user, session)


@router.delete("/friendship/{friendship_id}", status_code=204, response_class=Response)
async def remove_friendship(
    friendship_id: shared_contracts.DatabaseID,
    current_user: CurrentUser,
    session: AsyncRequestSession,
) -> None:
    await handler.remove_friendship(friendship_id, current_user, session)
