from datetime import UTC, datetime, timedelta
from hashlib import sha256
from secrets import token_urlsafe

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.guardians import models, repo
from app.modules.guardians.contracts import (
    Invitation,
)
from app.modules.guardians.dependencies import CurrentUser, is_current, lock_link
from app.modules.users.public import get_active_account_uuid_async
from app.shared.security.rate_limit import auth_attempt_budget

PAIRING_WINDOW = timedelta(minutes=15)
_INVITE_ATTEMPTS = auth_attempt_budget("guardians:invite-user", attempts=5, seconds=300)


async def create_invite(current_user: CurrentUser, session: AsyncSession):
    if not current_user.is_youth:
        raise HTTPException(
            status_code=403, detail="Only a younger skater can create a pairing code"
        )
    await run_in_threadpool(_INVITE_ATTEMPTS.check, current_user.id)
    row = await lock_link(session, current_user.id)
    skater_uuid = await get_active_account_uuid_async(session, current_user.id)
    if skater_uuid is None:
        raise HTTPException(status_code=401, detail="Account unavailable")
    if row is not None and row.skater_uuid != skater_uuid:
        raise HTTPException(status_code=503, detail="Guardian pairing unavailable")
    now = datetime.now(UTC)
    if row and row.guardian_id is not None and is_current(row, now):
        raise HTTPException(
            status_code=409, detail="Remove the existing guardian or request first"
        )
    if row is None:
        row = models.GuardianLink(skater_id=current_user.id, skater_uuid=skater_uuid)
        repo.add_link(session, row)
    code = token_urlsafe(18)
    expires_at = now + PAIRING_WINDOW
    row.guardian_id = None
    row.guardian_uuid = None
    row.invite_digest = sha256(code.encode()).hexdigest()
    row.expires_at = expires_at
    row.confirmed = False
    row.shared_check_in_id = None
    row.shared_check_in_uuid = None
    await session.commit()
    return Invitation(code=code, expires_at=expires_at)
