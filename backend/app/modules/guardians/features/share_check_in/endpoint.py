from datetime import timedelta

from fastapi import APIRouter

from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.guardians.contracts import (
    CheckInInput,
    SharedCheckIn,
)
from app.modules.guardians.dependencies import CurrentUser
from app.modules.guardians.features.share_check_in import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
PAIRING_WINDOW = timedelta(minutes=15)


@router.post("/check-in", response_model=SharedCheckIn)
async def share_check_in(payload: CheckInInput, current_user: CurrentUser, session: AsyncRequestSession):
    return await _handler.share_check_in(payload, current_user, session)
