from datetime import timedelta

from fastapi import APIRouter

from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.guardians.contracts import (
    Invitation,
)
from app.modules.guardians.dependencies import CurrentUser
from app.modules.guardians.features.create_invitation import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute
from app.shared.security.rate_limit import auth_attempt_budget

router = APIRouter(route_class=JSONBodyRoute)
PAIRING_WINDOW = timedelta(minutes=15)
_INVITE_ATTEMPTS = auth_attempt_budget("guardians:invite-user", attempts=5, seconds=300)


@router.post("/invite", response_model=Invitation, status_code=201)
async def create_invite(current_user: CurrentUser, session: AsyncRequestSession):
    return await _handler.create_invite(current_user, session)
