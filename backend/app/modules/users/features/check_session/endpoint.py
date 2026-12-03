from typing import Annotated

from fastapi import APIRouter, Depends, Response

import app.modules.auth.public as security
from app.modules.users.features.check_session import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get(
    "/session", status_code=204, response_class=Response, include_in_schema=False
)
async def check_session(
    _user: Annotated[security.Principal, Depends(security.get_async_principal)],
) -> Response:
    return _handler.check_session(_user)
