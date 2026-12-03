from typing import Annotated

from fastapi import APIRouter, Depends, status

import app.modules.skateparks.contracts as skateparks_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.skateparks.features.submit_park import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute
from app.shared.security.rate_limit import auth_attempt_budget

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]
_PARK_SUBMISSION_ATTEMPTS = auth_attempt_budget(
    "skateparks:submit-user", attempts=6, seconds=900
)


@router.post(
    "",
    response_model=skateparks_contracts.Skatepark,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False,
)
@router.post("/", response_model=skateparks_contracts.Skatepark, status_code=status.HTTP_201_CREATED)
async def create_new_skatepark(
    park: skateparks_contracts.SkateparkCreate, current_user: CurrentUser, session: AsyncRequestSession
):
    return await _handler.create_new_skatepark(park, current_user, session)
