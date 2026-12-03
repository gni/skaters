from datetime import timedelta

from fastapi import APIRouter

from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.guardians.contracts import (
    CodeInput,
    Pairing,
)
from app.modules.guardians.dependencies import CurrentUser
from app.modules.guardians.features.claim_invitation import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute
from app.shared.security.rate_limit import auth_attempt_budget

router = APIRouter(route_class=JSONBodyRoute)
PAIRING_WINDOW = timedelta(minutes=15)
_CLAIM_ATTEMPTS = auth_attempt_budget("guardians:claim-user", attempts=8, seconds=300)


@router.post("/claim", response_model=Pairing)
async def claim_invite(payload: CodeInput, current_user: CurrentUser, session: AsyncRequestSession):
    return await _handler.claim_invite(payload, current_user, session)
