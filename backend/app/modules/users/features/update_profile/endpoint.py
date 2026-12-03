from typing import Annotated

from fastapi import APIRouter, Depends

import app.modules.auth.public as security
import app.modules.users.contracts as users_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.users.features.update_profile import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.put("/me", response_model=users_contracts.Profile)
async def update_current_user_profile(
    profile_in: users_contracts.ProfileUpdate,
    current_user: Annotated[security.Principal, Depends(security.get_async_principal)],
    session: AsyncRequestSession,
):
    return await _handler.update_current_user_profile(profile_in, current_user, session)
