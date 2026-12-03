from fastapi import APIRouter, BackgroundTasks, Request, status

import app.modules.auth.contracts as auth_contracts
import app.shared.contracts as shared_contracts
from app.modules.auth.features.password_reset import handler as _handler
from app.modules.auth.support import PasswordResetSender
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post(
    "/password-reset/request",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=shared_contracts.MessageResponse,
)
async def request_password_reset(
    payload: auth_contracts.PasswordResetRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    session: AsyncRequestSession,
    sender: PasswordResetSender,
):
    return await _handler.request_password_reset(payload, request, background_tasks, session, sender)


@router.post("/password-reset/confirm", status_code=status.HTTP_204_NO_CONTENT)
async def confirm_password_reset(
    payload: auth_contracts.PasswordResetConfirm, request: Request, session: AsyncRequestSession
):
    return await _handler.confirm_password_reset(payload, request, session)
