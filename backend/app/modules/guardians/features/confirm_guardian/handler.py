from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.guardians.contracts import (
    ConfirmInput,
    Pairing,
)
from app.modules.guardians.dependencies import CurrentUser, is_current, lock_link
from app.modules.users.public import get_account_async, get_account_uuids_async
from app.shared.security.rate_limit import auth_attempt_budget

_CONFIRM_ATTEMPTS = auth_attempt_budget(
    "guardians:confirm-user", attempts=8, seconds=300
)


async def confirm_guardian(
    payload: ConfirmInput,
    current_user: CurrentUser,
    session: AsyncSession,
):
    if not current_user.is_youth:
        raise HTTPException(
            status_code=403, detail="Only the skater can confirm a guardian"
        )
    await run_in_threadpool(_CONFIRM_ATTEMPTS.check, current_user.id)
    row = await lock_link(session, current_user.id)
    if (
        not row
        or row.guardian_id is None
        or row.confirmed
        or row.invite_digest != payload.code
        or not is_current(row, datetime.now(UTC))
    ):
        raise HTTPException(
            status_code=409, detail="No matching pending request. Refresh and try again"
        )
    guardian = await get_account_async(session, row.guardian_id)
    identities = await get_account_uuids_async(session, {current_user.id, row.guardian_id})
    if (
        not guardian
        or not guardian.is_active
        or guardian.is_youth
        or current_user.id not in identities
        or row.guardian_id not in identities
        or row.skater_uuid != identities[current_user.id]
        or row.guardian_uuid != identities[row.guardian_id]
    ):
        raise HTTPException(status_code=409, detail="Guardian account unavailable")
    if not guardian.username or guardian.username.lower() != payload.username:
        raise HTTPException(
            status_code=409,
            detail="Guardian username changed. Refresh and check the account again",
        )
    row.confirmed = True
    row.invite_digest = None
    row.expires_at = None
    result = Pairing(
        skater_id=current_user.id, status="linked", username=guardian.username
    )
    await session.commit()
    return result
