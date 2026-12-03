from fastapi import APIRouter, Response

from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.meetups.features.list_active import handler as _handler
from app.modules.meetups.support import ActiveSpot, CurrentUser
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/active", response_model=list[ActiveSpot])
async def list_active_spots(
    current_user: CurrentUser,
    session: AsyncRequestSession,
    response: Response,
):
    return await _handler.list_active_spots(current_user, session, response)
