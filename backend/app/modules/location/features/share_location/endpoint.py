
from fastapi import APIRouter

import app.modules.location.contracts as location_contracts
import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.location.features.share_location import handler as _handler
from app.modules.location.revisions import (
    SharePrecondition,
)
from app.modules.location.support import CurrentUser
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post(
    "/share/{friend_id}",
    response_model=location_contracts.LocationShare,
)
async def share_location_with_friend(
    friend_id: shared_contracts.DatabaseID,
    current_user: CurrentUser,
    session: AsyncRequestSession,
    revision: SharePrecondition = None,
):
    return await _handler.share_location_with_friend(friend_id, current_user, session, revision)
