from fastapi import HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.modules.auth.contracts as auth_contracts
from app.modules.auth import async_challenges
from app.modules.auth import sessions as security
from app.modules.auth.support import (
    _EMAIL_CONFIRM_ATTEMPTS,
    _EMAIL_REQUEST_ATTEMPTS,
    CookieToken,
    VerificationSender,
    _durable_email_delivery,
    _email_delivery_mode,
    _send_or_queue,
)
from app.shared.mail.smtp import VerificationDeliveryError


async def email_verification_status(
    request: Request, token: CookieToken, session: AsyncSession, sender: VerificationSender
) -> dict[str, bool]:
    identity = security.read_token(token, purpose="session") if token else None
    security.require_matching_session(request, identity.session_id if identity else None)
    user = await security.get_session_user_async(identity, session) if identity is not None else None
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in to check your email verification status")
    return {
        "verified": user.email_verified_at is not None,
        "delivery_available": sender is not None and _email_delivery_mode() is not None,
    }


async def request_email_verification(
    request: Request, token: CookieToken, session: AsyncSession, sender: VerificationSender
):
    identity = security.read_token(token, purpose="session") if token else None
    security.require_matching_session(request, identity.session_id if identity else None)
    if identity is None or await security.get_session_user_async(identity, session) is None:
        raise HTTPException(status_code=401, detail="Sign in to verify your email")
    if sender is None:
        raise HTTPException(status_code=503, detail="Verification email is unavailable")
    durable = _durable_email_delivery("Verification email is unavailable")
    await run_in_threadpool(_EMAIL_REQUEST_ATTEMPTS.check, identity.user_id)
    challenge = await async_challenges.issue_email_verification(identity.user_id, session)
    if await security.get_session_user_async(identity, session) is None:
        raise HTTPException(status_code=401, detail="Sign in to verify your email")
    if durable and challenge is not None:
        try:
            await async_challenges.stage_verification_delivery(session, challenge[1])
        except ValueError:
            raise HTTPException(status_code=503, detail="Verification email is unavailable") from None
    await session.commit()
    if not durable and challenge is not None:
        recipient, verification_token = challenge
        try:
            await run_in_threadpool(_send_or_queue, sender, recipient, verification_token, kind="verification")
        except VerificationDeliveryError:
            raise HTTPException(status_code=503, detail="Verification email is unavailable") from None
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def confirm_email_verification(
    request: Request, payload: auth_contracts.EmailVerificationConfirm,
    token: CookieToken, session: AsyncSession,
):
    identity = security.read_token(token, purpose="session") if token else None
    security.require_matching_session(request, identity.session_id if identity else None)
    if identity is None or await security.get_session_user_async(identity, session) is None:
        raise HTTPException(status_code=401, detail="Sign in to verify your email")
    await run_in_threadpool(_EMAIL_CONFIRM_ATTEMPTS.check, identity.user_id)
    redeemed = await async_challenges.redeem_email_verification(identity.user_id, payload.token, session)
    if await security.get_session_user_async(identity, session) is None:
        raise HTTPException(status_code=401, detail="Sign in to verify your email")
    if not redeemed:
        raise HTTPException(status_code=400, detail="Invalid or expired verification token")
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
