from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.modules.auth.public import Principal, get_async_principal
from app.modules.friends.contracts import AccountAbuseReportCreate
from app.modules.friends.features.report_account.handler import report_account
from app.shared.contracts import DatabaseID
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post('/reports/{user_id}', status_code=204, response_class=Response)
async def submit_account_report(request: Request, user_id: DatabaseID, payload: AccountAbuseReportCreate, principal: Annotated[Principal, Depends(get_async_principal)], session: AsyncRequestSession) -> Response:
    return await report_account(request, user_id, payload, principal, session)
