from fastapi import APIRouter

import app.modules.location.contracts as location_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.location.features.list_viewers import handler as _handler
from app.modules.location.support import CurrentUser
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/viewers", response_model=list[location_contracts.LocationShare])
async def get_users_viewing_my_location(current_user: CurrentUser, session: AsyncRequestSession):
    return await _handler.get_users_viewing_my_location(current_user, session)
