from fastapi import APIRouter, Request

import app.modules.skateparks.contracts as skateparks_contracts
import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.admin.features.update_park_status import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.patch("/skateparks/{park_id}/status", response_model=skateparks_contracts.Skatepark)
async def update_skatepark_status(
    request: Request,
    park_id: shared_contracts.DatabaseID,
    status_update: skateparks_contracts.SkateparkStatusUpdate,
    session: AsyncRequestSession,
):
    "Update a skatepark's status (e.g., from pending to verified)."
    return await _handler.update_skatepark_status(request, park_id, status_update, session)
