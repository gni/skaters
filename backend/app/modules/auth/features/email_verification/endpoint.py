from fastapi import APIRouter, Request, status

import app.modules.auth.contracts as auth_contracts
from app.modules.auth.features.email_verification.handler import (
    confirm_email_verification as confirm,
    email_verification_status as get_status,
    request_email_verification as issue,
)
from app.modules.auth.support import CookieToken, VerificationSender
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/email-verification/status")
async def email_verification_status(request: Request, token: CookieToken, session: AsyncRequestSession, sender: VerificationSender) -> dict[str, bool]:
    return await get_status(request, token, session, sender)


@router.post("/email-verification/request", status_code=status.HTTP_204_NO_CONTENT)
async def request_email_verification(request: Request, token: CookieToken, session: AsyncRequestSession, sender: VerificationSender):
    return await issue(request, token, session, sender)


@router.post("/email-verification/confirm", status_code=status.HTTP_204_NO_CONTENT)
async def confirm_email_verification(request: Request, payload: auth_contracts.EmailVerificationConfirm, token: CookieToken, session: AsyncRequestSession):
    return await confirm(request, payload, token, session)
