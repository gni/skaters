from fastapi import (
    APIRouter,
    Request,
    Response,
    status,
)

import app.modules.auth.contracts as auth_contracts
import app.modules.users.contracts as users_contracts
from app.modules.auth.features.register import handler as _handler
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post(
    "/register", response_model=users_contracts.User, status_code=status.HTTP_201_CREATED
)
async def register_new_user(
    user_in: auth_contracts.PublicRegistration, session: AsyncRequestSession, response: Response, request: Request
):
    return await _handler.register_new_user(user_in, session, response, request)
