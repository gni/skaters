from fastapi import APIRouter, Response

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.guardians.dependencies import CurrentUser
from app.modules.guardians.features.remove_pairing import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.delete("/{skater_id}", status_code=204, response_class=Response)
async def remove_pairing(skater_id: shared_contracts.DatabaseID, current_user: CurrentUser, session: AsyncRequestSession):
    return await _handler.remove_pairing(skater_id, current_user, session)
