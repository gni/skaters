from fastapi import (
    APIRouter,
    Request,
    Response,
)

import app.shared.contracts as shared_contracts
from app.modules.auth.features.logout import handler as _handler
from app.modules.auth.support import CookieToken
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post("/logout", response_model=shared_contracts.MessageResponse)
async def logout(response: Response, request: Request, token: CookieToken, session: AsyncRequestSession):
    return await _handler.logout(response, request, token, session)


@router.post("/logout-all", response_model=shared_contracts.MessageResponse)
async def logout_all(request: Request, response: Response, token: CookieToken, session: AsyncRequestSession):
    return await _handler.logout_all(request, response, token, session)
