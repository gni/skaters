
from fastapi import (
    APIRouter,
    Request,
    Response,
)

import app.modules.auth.contracts as auth_contracts
import app.shared.contracts as shared_contracts
from app.modules.auth.features.change_password import handler as _handler
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.support import (
    CookieToken,
)
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post("/change-password", response_model=shared_contracts.MessageResponse)
async def change_password(
    request: Request,
    payload: auth_contracts.PasswordChange,
    response: Response,
    token: CookieToken,
    session: AsyncRequestSession,
):
    return await _handler.change_password(request, payload, response, token, session)
