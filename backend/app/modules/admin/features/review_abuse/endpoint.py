from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response

from app.modules.admin.features.review_abuse import handler
from app.modules.auth.public import Principal, get_async_admin_principal
from app.modules.friends.contracts import AccountAbuseDecision, AccountAbuseReview
from app.shared.contracts import DatabaseID
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get('/accounts/reports', response_model=list[AccountAbuseReview])
async def get_account_reports(response: Response, admin: Annotated[Principal, Depends(get_async_admin_principal)], session: AsyncRequestSession, limit: Annotated[int, Query(ge=1, le=100)] = 50, before: Annotated[str | None, Query(min_length=1, max_length=386)] = None):
    return await handler.list_abuse_reports(response, admin, session, limit, before)


@router.post('/accounts/reports/{report_id}/resolve', status_code=204, response_class=Response)
async def resolve_account_report(request: Request, report_id: DatabaseID, decision: AccountAbuseDecision, session: AsyncRequestSession) -> Response:
    return await handler.resolve_abuse_report(request, report_id, decision, session)
