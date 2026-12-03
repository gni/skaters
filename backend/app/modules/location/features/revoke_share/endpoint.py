from fastapi import APIRouter

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.location.features.revoke_share import handler as _handler
from app.modules.location.support import CurrentUser
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.delete("/share/{viewer_id}", response_model=shared_contracts.MessageResponse)
async def revoke_location_share(
    viewer_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncRequestSession
):
    return await _handler.revoke_location_share(viewer_id, current_user, session)
