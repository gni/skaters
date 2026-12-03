from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.skateparks import contracts, models, repo
from app.modules.users.public import lock_park_profile_async
from app.shared.time import as_utc


CONDITION_LIFETIMES = {
    'surface': timedelta(hours=2),
    'attendance': timedelta(hours=1),
    'equipment': timedelta(hours=24),
    'access': timedelta(hours=6),
}
REPORT_COOLDOWN = timedelta(minutes=1)


async def require_verified_park(session: AsyncSession, park_id: int) -> None:
    park = await repo.AsyncSkateparkRepository(session).get(park_id)
    if park is None or park.status != models.SkateparkStatus.verified:
        raise HTTPException(status_code=404, detail='Verified skatepark not found')


async def summarize_conditions(session: AsyncSession, park_id: int, now: datetime) -> contracts.ParkConditions:
    report = models.ParkConditionReport
    rows = (await session.execute(
        select(
            report.category,
            report.observation,
            func.count(),
            func.max(report.observed_at),
            func.min(report.expires_at),
        )
        .where(report.park_id == park_id, report.expires_at > now)
        .group_by(report.category, report.observation)
        .order_by(report.category, func.max(report.observed_at).desc(), report.observation)
    )).all()
    return contracts.ParkConditions(
        park_id=park_id,
        conditions=[
            contracts.ParkConditionSummary(
                category=category,
                observation=observation,
                report_count=count,
                observed_at=as_utc(observed_at),
                next_expiry_at=as_utc(expires_at),
            )
            for category, observation, count, observed_at, expires_at in rows
        ],
    )


async def get_conditions(park_id: int, session: AsyncSession) -> contracts.ParkConditions:
    await require_verified_park(session, park_id)
    return await summarize_conditions(session, park_id, datetime.now(UTC))


async def submit_conditions(park_id: int, payload: contracts.ParkConditionCreate, user_id: int, session: AsyncSession) -> contracts.ParkConditions:
    observations = payload.model_dump(exclude_none=True)
    if not observations:
        raise HTTPException(status_code=400, detail='Select at least one observation')

    # Serialize submissions by the same account using the existing profile lock.
    await lock_park_profile_async(session, user_id)
    owner_uuid = await repo.require_owner_uuid_async(session, user_id)
    await require_verified_park(session, park_id)
    now = datetime.now(UTC)
    report = models.ParkConditionReport
    last_report = await session.scalar(
        select(func.max(report.observed_at)).where(report.user_uuid == owner_uuid)
    )
    if last_report is not None and now - as_utc(last_report) < REPORT_COOLDOWN:
        raise HTTPException(status_code=429, detail='Wait one minute before reporting again')

    for category, observation in observations.items():
        existing = await session.get(report, (owner_uuid, park_id, category))
        if existing is None:
            existing = report(user_uuid=owner_uuid, user_id=user_id, park_id=park_id, category=category)
            session.add(existing)
        existing.observation = observation
        existing.observed_at = now
        existing.expires_at = now + CONDITION_LIFETIMES[category]

    await session.flush()
    result = await summarize_conditions(session, park_id, now)
    await session.commit()
    return result
