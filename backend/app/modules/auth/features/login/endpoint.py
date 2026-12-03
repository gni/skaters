
from fastapi import (
    APIRouter,
    Request,
    Response,
)

import app.modules.auth.contracts as auth_contracts
import app.shared.contracts as shared_contracts
from app.modules.auth.features.login import handler as _handler
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
private_router = APIRouter(route_class=JSONBodyRoute)


@router.post("/login", response_model=shared_contracts.MessageResponse)
async def login_for_access_token(
    response: Response, user_data: auth_contracts.UserLogin, session: AsyncRequestSession, request: Request
):
    return await _handler.login_for_access_token(response, user_data, session, request)


@private_router.post("/login", response_model=shared_contracts.MessageResponse)
async def admin_login_for_access_token(
    response: Response, user_data: auth_contracts.AdminLogin, session: AsyncRequestSession, request: Request
):
    return await _handler.login_for_access_token(response, user_data, session, request)
