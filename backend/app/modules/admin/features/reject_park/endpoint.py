from fastapi import APIRouter, Request, Response

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.admin.features.reject_park import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.delete(
    "/skateparks/{park_id}/pending", status_code=204, response_class=Response
)
async def reject_pending_skatepark(
    request: Request,
    park_id: shared_contracts.DatabaseID,
    session: AsyncRequestSession,
):
    return await _handler.reject_pending_skatepark(request, park_id, session)
