"""Asynchronous account challenges. Callers own the transaction."""

from datetime import UTC, datetime
from secrets import token_urlsafe

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.auth import email_verification, password_reset
from app.modules.auth.models import (
    AuthSession,
    EmailVerificationChallenge,
    PasswordResetChallenge,
)
from app.modules.auth.reset_delivery import delivery_cipher
from app.modules.users.public import (
    find_verified_email_account_async,
    get_active_account_uuid_async,
    lock_unverified_email_async,
    lock_verified_email_account_async,
    mark_email_verified_async,
    update_password_hash_async,
)
from app.shared.security.password import get_password_hash


async def _lock_unverified_email(user_id: int, session: AsyncSession) -> str | None:
    return await lock_unverified_email_async(session, user_id)


async def issue_email_verification(user_id: int, session: AsyncSession) -> tuple[str, str] | None:
    email = await _lock_unverified_email(user_id, session)
    if email is None:
        return None
    owner_uuid = await get_active_account_uuid_async(session, user_id)
    if owner_uuid is None:
        return None
    token = token_urlsafe(32)
    challenges = EmailVerificationChallenge.__table__
    await session.execute(challenges.delete().where(challenges.c.user_id == user_id))
    await session.execute(challenges.insert().values(
        user_id=user_id,
        user_uuid=owner_uuid,
        email=email,
        token_digest=email_verification._verification_digest(token),
        expires_at=datetime.now(UTC) + email_verification._CHALLENGE_LIFETIME,
    ))
    return email, token


async def redeem_email_verification(user_id: int, token: str, session: AsyncSession) -> bool:
    if email_verification._TOKEN_FORMAT.fullmatch(token) is None:
        return False
    email = await _lock_unverified_email(user_id, session)
    if email is None:
        return False
    owner_uuid = await get_active_account_uuid_async(session, user_id)
    if owner_uuid is None:
        return False
    now = datetime.now(UTC)
    challenges = EmailVerificationChallenge.__table__
    result = await session.execute(challenges.delete().where(
        challenges.c.user_id == user_id,
        challenges.c.user_uuid == owner_uuid,
        challenges.c.email == email,
        challenges.c.token_digest == email_verification._verification_digest(token),
        challenges.c.expires_at > now,
    ))
    if result.rowcount != 1:
        return False
    await mark_email_verified_async(session, user_id, now)
    return True


async def _lock_verified_account(user_id: int, email: str, session: AsyncSession) -> bool:
    return await lock_verified_email_account_async(session, user_id, email)


async def issue_password_reset(email: str, session: AsyncSession) -> tuple[str, str] | None:
    user_id = await find_verified_email_account_async(session, email)
    if user_id is None or not await _lock_verified_account(user_id, email, session):
        return None
    owner_uuid = await get_active_account_uuid_async(session, user_id)
    if owner_uuid is None:
        return None
    now = datetime.now(UTC)
    challenges = PasswordResetChallenge.__table__
    pending = await session.scalar(select(challenges.c.user_id).where(
        challenges.c.user_id == user_id,
        challenges.c.email == email,
        challenges.c.expires_at > now,
    ))
    if pending is not None:
        return None
    await password_reset.invalidate_password_reset_async(user_id, session)
    token = token_urlsafe(32)
    await session.execute(challenges.insert().values(
        user_id=user_id,
        user_uuid=owner_uuid,
        email=email,
        token_digest=password_reset._digest(token),
        expires_at=now + password_reset._LIFETIME,
    ))
    return email, token


async def redeem_password_reset(token: str, new_password: str, session: AsyncSession) -> bool:
    if password_reset._TOKEN_FORMAT.fullmatch(token) is None:
        return False
    challenges = PasswordResetChallenge.__table__
    digest = password_reset._digest(token)
    result = await session.execute(select(challenges.c.user_id, challenges.c.email).where(
        challenges.c.token_digest == digest,
        challenges.c.expires_at > datetime.now(UTC),
    ))
    challenge = result.one_or_none()
    if challenge is None:
        return False
    user_id, email = challenge
    await session.rollback()
    new_hash = await run_in_threadpool(get_password_hash, new_password)
    if not await _lock_verified_account(user_id, email, session):
        return False
    owner_uuid = await get_active_account_uuid_async(session, user_id)
    if owner_uuid is None:
        return False
    consumed = await session.execute(challenges.delete().where(
        challenges.c.user_id == user_id,
        challenges.c.user_uuid == owner_uuid,
        challenges.c.email == email,
        challenges.c.token_digest == digest,
        challenges.c.expires_at > datetime.now(UTC),
    ))
    if consumed.rowcount != 1:
        return False
    await update_password_hash_async(session, user_id, new_hash)
    sessions = AuthSession.__table__
    await session.execute(sessions.delete().where(sessions.c.user_id == user_id))
    return True


async def _stage_delivery(session: AsyncSession, cipher, code: str, jobs, digest_code) -> None:
    result = await session.execute(jobs.update().where(
        jobs.c.token_digest == digest_code(code)
    ).values(
        delivery_payload=cipher.encrypt(code.encode("ascii")).decode("ascii"),
        delivery_due_at=datetime.now(UTC),
        delivery_attempts=0,
    ))
    if result.rowcount != 1:
        raise RuntimeError("Could not stage challenge email delivery")


async def stage_verification_delivery(session: AsyncSession, code: str) -> None:
    await _stage_delivery(
        session, delivery_cipher(), code,
        EmailVerificationChallenge.__table__, email_verification._verification_digest,
    )


async def stage_reset_delivery(session: AsyncSession, cipher, code: str) -> None:
    await _stage_delivery(
        session, cipher, code, PasswordResetChallenge.__table__, password_reset._digest,
    )
