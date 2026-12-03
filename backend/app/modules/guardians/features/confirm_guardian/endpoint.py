
from fastapi import APIRouter, Depends

from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import require_recent_account_auth_async
from app.modules.guardians.contracts import (
    ConfirmInput,
    Pairing,
)
from app.modules.guardians.dependencies import CurrentUser
from app.modules.guardians.features.confirm_guardian import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post("/confirm", response_model=Pairing)
async def confirm_guardian(
    payload: ConfirmInput,
    current_user: CurrentUser,
    session: AsyncRequestSession,
    _: None = Depends(require_recent_account_auth_async),
):
    return await _handler.confirm_guardian(payload, current_user, session)
