from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.modules.auth.public import Principal, get_async_principal
from app.modules.skateparks.contracts import ParkCorrectionCreate
from app.modules.skateparks.features.report_issue.handler import report_issue
from app.shared.contracts import DatabaseID
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.post('/{park_id}/corrections', status_code=204, response_class=Response)
async def submit_park_correction(request: Request, park_id: DatabaseID, payload: ParkCorrectionCreate, current_user: CurrentUser, session: AsyncRequestSession) -> Response:
    return await report_issue(request, park_id, payload, current_user, session)
