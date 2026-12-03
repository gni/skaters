
from fastapi import APIRouter

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.location.public import (
    SharePrecondition,
)
from app.modules.meetups.features.set_spot import handler as _handler
from app.modules.meetups.support import (
    CurrentUser,
    SpotProposal,
)
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.put("/{friend_id}", status_code=204)
async def set_spot(
    friend_id: shared_contracts.DatabaseID,
    position: SpotProposal,
    current_user: CurrentUser,
    session: AsyncRequestSession,
    revision: SharePrecondition = None,
):
    return await _handler.set_spot(friend_id, position, current_user, session, revision)
