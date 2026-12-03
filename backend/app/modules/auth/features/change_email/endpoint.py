from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.modules.auth.contracts import EmailChangeConfirm, EmailChangeRequest, EmailChangeStatus
from app.modules.auth.features.change_email import handler
from app.modules.auth.public import Principal, get_async_principal
from app.modules.auth.support import EmailChangeSender
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)
CurrentUser = Annotated[Principal, Depends(get_async_principal)]


@router.get('/email-change/status', response_model=EmailChangeStatus)
async def email_change_status(principal: CurrentUser, sender: EmailChangeSender, response: Response):
    response.headers['Cache-Control'] = 'no-store'
    return handler.delivery_status(principal, sender)


@router.post('/email-change/request', status_code=204, response_class=Response)
async def request_email_change(request: Request, payload: EmailChangeRequest, principal: CurrentUser, session: AsyncRequestSession, sender: EmailChangeSender):
    return await handler.request_change(request, payload, principal, session, sender)


@router.post('/email-change/confirm', status_code=204, response_class=Response)
async def confirm_email_change(request: Request, payload: EmailChangeConfirm, principal: CurrentUser, session: AsyncRequestSession):
    return await handler.confirm_change(request, payload, principal, session)
