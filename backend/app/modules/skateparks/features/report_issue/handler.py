from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, Request, Response
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.auth.public import Principal
from app.modules.skateparks import contracts, models
from app.modules.skateparks.check_in_ownership import lock_check_in_owner
from app.shared.security.rate_limit import auth_attempt_budget

_REPORT_ATTEMPTS = auth_attempt_budget('skateparks:correction-user', attempts=6, seconds=900)
_REPORT_LIFETIME = timedelta(days=90)
_MAX_PENDING = 10


async def report_issue(request: Request, park_id: int, payload: contracts.ParkCorrectionCreate, principal: Principal, session: AsyncSession) -> Response:
    await run_in_threadpool(_REPORT_ATTEMPTS.check, str(principal.stable_id))
    await lock_check_in_owner(request, session, principal)
    park = await session.scalar(select(models.Skatepark).where(
        models.Skatepark.id == park_id,
        models.Skatepark.status == models.SkateparkStatus.verified,
    ).with_for_update(read=True))
    if park is None:
        raise HTTPException(status_code=404, detail='Verified skatepark not found')
    now = datetime.now(UTC)
    report = models.ParkCorrectionReport
    await session.execute(delete(report).where(
        report.user_uuid == principal.stable_id,
        report.user_id == principal.id,
        report.expires_at <= now,
    ))
    # The account lock serializes the pending-count and duplicate checks.
    if await session.scalar(select(report.id).where(
        report.user_uuid == principal.stable_id,
        report.park_id == park_id,
    ).limit(1)) is not None:
        raise HTTPException(status_code=409, detail='You already have a correction awaiting review for this park')
    count = await session.scalar(select(func.count()).select_from(report).where(
        report.user_uuid == principal.stable_id,
        report.expires_at > now,
    ))
    if count >= _MAX_PENDING:
        raise HTTPException(status_code=409, detail='Too many park corrections awaiting review')
    session.add(report(
        user_id=principal.id, user_uuid=principal.stable_id, park_id=park_id,
        **payload.model_dump(),
        park_snapshot=contracts.ParkCorrectionSnapshot.model_validate(park).model_dump(mode='json'),
        created_at=now, expires_at=now + _REPORT_LIFETIME,
    ))
    await session.commit()
    return Response(status_code=204, headers={'Cache-Control': 'no-store'})
