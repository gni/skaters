from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import token_urlsafe

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.guardians import repo
from app.modules.guardians.contracts import (
    CodeInput,
    Pairing,
)
from app.modules.guardians.dependencies import CurrentUser, is_current, lock_link
from app.modules.users.public import get_account_async, get_account_uuids_async
from app.shared.security.rate_limit import auth_attempt_budget

PAIRING_WINDOW = timedelta(minutes=15)
_CLAIM_ATTEMPTS = auth_attempt_budget("guardians:claim-user", attempts=8, seconds=300)


async def claim_invite(payload: CodeInput, current_user: CurrentUser, session: AsyncSession):
    if current_user.is_youth:
        raise HTTPException(
            status_code=403, detail="Only a guardian account can enter a pairing code"
        )
    guardian = await get_account_async(session, current_user.id)
    if guardian is None or not guardian.username:
        raise HTTPException(
            status_code=409,
            detail="Choose a username in your profile before claiming a pairing code",
        )
    await run_in_threadpool(_CLAIM_ATTEMPTS.check, current_user.id)
    digest = sha256(payload.code.encode()).hexdigest()
    skater_id = await repo.find_invited_skater(session, digest, datetime.now(UTC))
    if skater_id is None or skater_id == current_user.id:
        raise HTTPException(
            status_code=404, detail="Invalid, used or expired pairing code"
        )
    row = await lock_link(session, skater_id)
    now = datetime.now(UTC)
    skater = await get_account_async(session, skater_id)
    identities = await get_account_uuids_async(session, {skater_id, current_user.id})
    if (
        not row
        or skater_id not in identities
        or current_user.id not in identities
        or row.skater_uuid != identities[skater_id]
        or row.invite_digest != digest
        or row.guardian_id is not None
        or row.guardian_uuid is not None
        or not is_current(row, now)
        or not skater
        or not skater.is_active
        or not skater.is_youth
    ):
        raise HTTPException(
            status_code=404, detail="Invalid, used or expired pairing code"
        )
    row.guardian_id = current_user.id
    row.guardian_uuid = identities[current_user.id]
    row.invite_digest = token_urlsafe(18)
    row.expires_at = now + PAIRING_WINDOW
    result = Pairing(
        skater_id=skater_id,
        status="pending",
        username=skater.username,
        expires_at=row.expires_at,
    )
    await session.commit()
    return result
