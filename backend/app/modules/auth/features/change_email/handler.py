from datetime import UTC, datetime
from hmac import digest
from secrets import token_urlsafe

from fastapi import HTTPException, Request, Response
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.admin.public import record_security_event_async
from app.modules.auth import sessions as security
from app.modules.auth.contracts import EmailChangeConfirm, EmailChangeRequest, EmailChangeStatus, SessionAccountSnapshot
from app.modules.auth.email_change import CHALLENGE_LIFETIME, email_change_delivery_is_current, email_change_digest
from app.modules.auth.models import AuthSession, EmailChangeChallenge, EmailVerificationChallenge, PasswordResetChallenge, SpentRefreshToken
from app.modules.auth.public import Principal
from app.modules.auth.reset_delivery import delivery_cipher
from app.modules.auth.support import (
    EmailChangeSender, _EMAIL_CHANGE_CONFIRM_ATTEMPTS, _EMAIL_CHANGE_IP_ATTEMPTS,
    _EMAIL_CHANGE_RECIPIENT_ATTEMPTS, _EMAIL_CHANGE_REQUEST_ATTEMPTS,
    _LOGIN_KEY, _durable_email_delivery, _email_delivery_mode,
)
from app.modules.users.public import change_verified_email_async, lock_active_account_for_auth_async
from app.shared.http.client_ip import rate_limit_ip_key
from app.shared.mail.smtp import VerificationDeliveryError


def unavailable() -> HTTPException:
    return HTTPException(status_code=401, detail='Account unavailable')


def invalid_code() -> HTTPException:
    return HTTPException(status_code=400, detail='Invalid or expired email change code')


def no_content() -> Response:
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})


async def lock_owner(request: Request, principal: Principal, session: AsyncSession) -> tuple[security.SessionIdentity, SessionAccountSnapshot]:
    if principal.is_superuser:
        raise HTTPException(status_code=403, detail='Email change unavailable')
    session_id = getattr(request.state, 'authenticated_session_id', None)
    if not session_id:
        raise unavailable()
    identity = security.SessionIdentity(principal.id, session_id)
    await session.rollback()
    # Same account-first lock order as login and password reset. Lock the
    # confirming session too, so logout or rotation cannot invalidate it mid-write.
    if not await lock_active_account_for_auth_async(session, principal.id):
        raise unavailable()
    locked = await session.execute(update(AuthSession).where(
        AuthSession.id == session_id,
        AuthSession.user_id == principal.id,
        AuthSession.user_uuid == principal.stable_id,
        AuthSession.expires_at > datetime.now(UTC),
    ).values(auth_time=AuthSession.auth_time))
    if locked.rowcount != 1:
        raise unavailable()
    user = await security.get_session_user_async(identity, session)
    if user is None or user.stable_id != principal.stable_id or user.is_superuser:
        raise unavailable()
    await security.require_recent_auth_async(request, user.id, user.is_superuser, session, admin=False)
    return identity, user


def delivery_status(principal: Principal, sender: EmailChangeSender) -> EmailChangeStatus:
    return EmailChangeStatus(delivery_available=not principal.is_superuser and sender is not None and _email_delivery_mode() is not None)


async def request_change(request: Request, payload: EmailChangeRequest, principal: Principal, session: AsyncSession, sender: EmailChangeSender) -> Response:
    if principal.is_superuser:
        raise HTTPException(status_code=403, detail='Email change unavailable')
    if sender is None:
        raise HTTPException(status_code=503, detail='Email change delivery is unavailable')
    durable = _durable_email_delivery('Email change delivery is unavailable')
    await security.require_recent_auth_async(request, principal.id, principal.is_superuser, session, admin=False)
    await run_in_threadpool(_EMAIL_CHANGE_REQUEST_ATTEMPTS.check, str(principal.stable_id))
    client_ip = request.client.host if request.client else 'unknown'
    await run_in_threadpool(_EMAIL_CHANGE_IP_ATTEMPTS.check, rate_limit_ip_key(client_ip))
    recipient = payload.email
    identifier = digest(_LOGIN_KEY, recipient.casefold().encode(), 'sha256').hex()
    await run_in_threadpool(_EMAIL_CHANGE_RECIPIENT_ATTEMPTS.check, identifier)
    identity, user = await lock_owner(request, principal, session)
    if recipient == user.email:
        raise HTTPException(status_code=400, detail='Choose a different email address')
    # Do not disclose whether the destination address already belongs to an
    # account. The uniqueness constraint is enforced only on confirmation.
    token = token_urlsafe(32)
    now = datetime.now(UTC)
    challenge = EmailChangeChallenge.__table__
    values = dict(user_id=user.id, user_uuid=user.stable_id,
                  session_id=identity.session_id, original_email=user.email,
                  email=recipient, token_digest=email_change_digest(token),
                  expires_at=now + CHALLENGE_LIFETIME)
    if durable:
        try:
            encrypted = delivery_cipher().encrypt(token.encode('ascii')).decode('ascii')
        except ValueError:
            raise HTTPException(status_code=503, detail='Email change delivery is unavailable') from None
        values.update(delivery_payload=encrypted, delivery_due_at=now, delivery_attempts=0)
    await session.execute(delete(challenge).where(challenge.c.user_id == user.id))
    await session.execute(challenge.insert().values(**values))
    await session.commit()
    if not durable:
        # Only the existing explicitly enabled non-durable mail mode may send
        # synchronously. Check the persisted operation again before delivery.
        try:
            if await run_in_threadpool(email_change_delivery_is_current, recipient, token):
                await run_in_threadpool(sender, recipient, token)
        except VerificationDeliveryError:
            raise HTTPException(status_code=503, detail='Email change delivery is unavailable') from None
    return no_content()


async def confirm_change(request: Request, payload: EmailChangeConfirm, principal: Principal, session: AsyncSession) -> Response:
    await security.require_recent_auth_async(request, principal.id, principal.is_superuser, session, admin=False)
    await run_in_threadpool(_EMAIL_CHANGE_CONFIRM_ATTEMPTS.check, str(principal.stable_id))
    identity, user = await lock_owner(request, principal, session)
    challenge = EmailChangeChallenge.__table__
    now = datetime.now(UTC)
    recipient = await session.scalar(delete(challenge).where(
        challenge.c.user_id == user.id,
        challenge.c.user_uuid == user.stable_id,
        challenge.c.session_id == identity.session_id,
        challenge.c.original_email == user.email,
        challenge.c.token_digest == email_change_digest(payload.token),
        challenge.c.expires_at > now,
    ).returning(challenge.c.email))
    if recipient is None:
        raise invalid_code()
    try:
        if not await change_verified_email_async(session, user.id, user.stable_id, user.email, recipient, now):
            raise unavailable()
    except IntegrityError:
        await session.rollback()
        # A caller who has proved mailbox ownership receives only a generic
        # conflict; no other account details are exposed.
        raise HTTPException(status_code=409, detail='Email change could not be completed') from None
    others = select(AuthSession.id).where(AuthSession.user_id == user.id, AuthSession.id != identity.session_id)
    await session.execute(delete(SpentRefreshToken).where(SpentRefreshToken.session_id.in_(others)))
    await session.execute(delete(AuthSession).where(AuthSession.user_id == user.id, AuthSession.id != identity.session_id))
    for model in (PasswordResetChallenge, EmailVerificationChallenge):
        await session.execute(delete(model).where(model.user_id == user.id))
    await record_security_event_async(session, request, 'email_changed', actor_id=user.id)
    await session.commit()
    return no_content()
