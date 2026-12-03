from typing import Annotated

from fastapi import APIRouter, Depends, Response

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_principal
from app.modules.friends.features.unblock_account import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.delete("/blocks/{user_id}", status_code=204, response_class=Response)
async def unblock_account(
    user_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncRequestSession
):
    return await _handler.unblock_account(user_id, current_user, session)
