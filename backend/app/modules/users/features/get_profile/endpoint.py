from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

import app.modules.auth.public as security
import app.modules.users.contracts as users_contracts
from app.modules.users.features.get_profile import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/me", response_model=users_contracts.User)
async def read_current_user(
    request: Request,
    response: Response,
    authenticated: Annotated[
        security.AuthenticatedAccount,
        Depends(security.get_async_account_with_identity),
    ],
):
    user = _handler.read_current_user(request, response, authenticated.account)
    response.headers["X-Skaters-Account-Identity"] = str(authenticated.stable_id)
    return user
