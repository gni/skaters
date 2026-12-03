
from fastapi import APIRouter, Response

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.meetups.features.list_spots import handler as _handler
from app.modules.meetups.support import (
    CurrentUser,
    VisibleSpot,
)
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/{friend_id}", response_model=list[VisibleSpot])
async def list_spots(
    friend_id: shared_contracts.DatabaseID,
    current_user: CurrentUser,
    session: AsyncRequestSession,
    response: Response,
):
    return await _handler.list_spots(friend_id, current_user, session, response)
