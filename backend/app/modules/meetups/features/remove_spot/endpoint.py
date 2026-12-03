from fastapi import APIRouter

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.meetups.features.remove_spot import handler as _handler
from app.modules.meetups.support import CurrentUser
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.delete("/{friend_id}", status_code=204)
async def remove_spot(friend_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncRequestSession):
    return await _handler.remove_spot(friend_id, current_user, session)
