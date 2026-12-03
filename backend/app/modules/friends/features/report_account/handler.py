from fastapi import HTTPException, Request, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.auth.public import Principal, SessionIdentity, get_session_principal_async
from app.modules.friends import async_repo as repo, contracts, models
from app.modules.users.public import get_account_async, get_account_uuids_async, is_administrator_async, lock_profile_row_async
from app.shared.security.rate_limit import auth_attempt_budget

_REPORT_ATTEMPTS = auth_attempt_budget('friends:abuse-report-user', attempts=5, seconds=900)
_MAX_PENDING = 10


async def report_account(request: Request, target_id: int, payload: contracts.AccountAbuseReportCreate, principal: Principal, session: AsyncSession) -> Response:
    if principal.is_youth or principal.is_superuser:
        raise HTTPException(status_code=403, detail='Account reporting unavailable')
    if target_id == principal.id:
        raise HTTPException(status_code=400, detail='Cannot report your own account')
    await run_in_threadpool(_REPORT_ATTEMPTS.check, str(principal.stable_id))
    # Lock both accounts in deterministic order to serialize reporting with
    # relationship changes, profile edits and account deletion.
    for user_id in sorted((principal.id, target_id)):
        await lock_profile_row_async(session, user_id)
    session_id = getattr(request.state, 'authenticated_session_id', None)
    current = await get_session_principal_async(SessionIdentity(principal.id, session_id), session) if session_id else None
    if current is None or current.stable_id != principal.stable_id:
        raise HTTPException(status_code=401, detail='Account unavailable')
    if current.is_youth or current.is_superuser:
        raise HTTPException(status_code=403, detail='Account reporting unavailable')
    target = await get_account_async(session, target_id)
    identities = await get_account_uuids_async(session, {principal.id, target_id})
    if target is None or not target.is_active or target.is_youth or target_id not in identities or await is_administrator_async(session, target_id):
        raise HTTPException(status_code=404, detail='Account not found')
    if identities.get(principal.id) != principal.stable_id:
        raise HTTPException(status_code=401, detail='Account unavailable')
    relationship = await repo.AsyncFriendshipRepository(session).find(principal.id, target_id)
    blocked = await session.get(models.UserBlock, (principal.id, target_id))
    own_block = blocked is not None and blocked.blocker_uuid == principal.stable_id and blocked.blocked_uuid == identities[target_id]
    accepted = relationship is not None and relationship.status == models.FriendshipStatus.accepted
    incoming = relationship is not None and relationship.status == models.FriendshipStatus.pending and relationship.requester_id == target_id
    if not (accepted or incoming or own_block):
        raise HTTPException(status_code=404, detail='Account not found')
    report = models.AccountAbuseReport
    if await session.scalar(select(report.id).where(report.reporter_uuid == principal.stable_id, report.target_uuid == identities[target_id]).limit(1)) is not None:
        raise HTTPException(status_code=409, detail='You already have a report awaiting review for this account')
    count = await session.scalar(select(func.count()).select_from(report).where(report.reporter_uuid == principal.stable_id))
    if count >= _MAX_PENDING:
        raise HTTPException(status_code=409, detail='Too many account reports awaiting review')
    session.add(report(reporter_id=principal.id, reporter_uuid=principal.stable_id, target_id=target_id, target_uuid=identities[target_id], reported_username=target.username, **payload.model_dump()))
    await session.commit()
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})
