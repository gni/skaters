import logging
from asyncio import sleep
from hmac import digest
from time import monotonic

from fastapi import BackgroundTasks, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

import app.modules.auth.contracts as auth_contracts
from app.modules.admin.public import record_security_event_async
from app.modules.auth import async_challenges
from app.modules.auth.reset_delivery import delivery_cipher
from app.modules.auth.support import (
    _LOGIN_KEY,
    _RESET_CONFIRM_IP_ATTEMPTS,
    _RESET_REQUEST_EMAIL_ATTEMPTS,
    _RESET_REQUEST_IP_ATTEMPTS,
    _RESET_RESPONSE_MIN_SECONDS,
    PasswordResetSender,
    _deliver_password_reset,
    _durable_email_delivery,
    _reject_common_password,
)
from app.shared.http.client_ip import rate_limit_ip_key


async def request_password_reset(
    payload: auth_contracts.PasswordResetRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    session: AsyncSession,
    sender: PasswordResetSender,
):
    started = monotonic()
    client_ip = request.client.host if request.client else "unknown"
    await run_in_threadpool(_RESET_REQUEST_IP_ATTEMPTS.check, rate_limit_ip_key(client_ip))
    if sender is None:
        raise HTTPException(status_code=503, detail="Password reset email is unavailable")
    identifier = digest(_LOGIN_KEY, payload.email.casefold().encode(), "sha256").hex()
    await run_in_threadpool(_RESET_REQUEST_EMAIL_ATTEMPTS.check, identifier)
    durable = _durable_email_delivery("Password reset email is unavailable")
    if durable:
        try:
            cipher = delivery_cipher()
        except ValueError:
            raise HTTPException(status_code=503, detail="Password reset email is unavailable") from None
    challenge = await async_challenges.issue_password_reset(payload.email, session)
    if challenge is not None:
        recipient, code = challenge
        if durable:
            await async_challenges.stage_reset_delivery(session, cipher, code)
        await session.commit()
        if not durable:
            background_tasks.add_task(_deliver_password_reset, sender, recipient, code)
    else:
        await session.rollback()
    remaining = _RESET_RESPONSE_MIN_SECONDS - (monotonic() - started)
    if remaining > 0:
        await sleep(remaining)
    return {"message": "If an eligible account exists, check your email for a reset code."}


async def confirm_password_reset(
    payload: auth_contracts.PasswordResetConfirm, request: Request, session: AsyncSession
):
    client_ip = request.client.host if request.client else "unknown"
    await run_in_threadpool(_RESET_CONFIRM_IP_ATTEMPTS.check, rate_limit_ip_key(client_ip))
    _reject_common_password(payload.new_password)
    if not await async_challenges.redeem_password_reset(payload.token, payload.new_password, session):
        raise HTTPException(status_code=400, detail="Invalid or expired password reset code")
    await record_security_event_async(session, request, "password_reset_confirmed")
    await session.commit()
    logging.getLogger(__name__).info(
        "security_event=password_reset_confirmed request_id=%s",
        getattr(request.state, "request_id", "unavailable"),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
