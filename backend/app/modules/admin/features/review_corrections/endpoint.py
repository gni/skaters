from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response

from app.modules.admin.features.review_corrections import handler
from app.modules.auth.public import Principal, get_async_admin_principal
from app.modules.skateparks.contracts import ParkCorrectionDecision, ParkCorrectionReview
from app.shared.contracts import DatabaseID
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get('/skateparks/corrections', response_model=list[ParkCorrectionReview])
async def list_park_corrections(response: Response, admin: Annotated[Principal, Depends(get_async_admin_principal)], session: AsyncRequestSession, limit: Annotated[int, Query(ge=1, le=100)] = 50, before: Annotated[str | None, Query(min_length=1, max_length=386)] = None):
    return await handler.list_corrections(response, admin, session, limit, before)


@router.post('/skateparks/corrections/{report_id}/resolve', status_code=204, response_class=Response)
async def resolve_park_correction(request: Request, report_id: DatabaseID, decision: ParkCorrectionDecision, session: AsyncRequestSession) -> Response:
    return await handler.review_correction(request, report_id, decision, session)
