from fastapi import APIRouter

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.location.features.get_revision import handler as _handler
from app.modules.location.support import CurrentUser
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/share/{friend_id}/revision", response_model=shared_contracts.ShareRevisionResponse)
async def get_location_revision(
    friend_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncRequestSession
):
    return await _handler.get_location_revision(friend_id, current_user, session)
