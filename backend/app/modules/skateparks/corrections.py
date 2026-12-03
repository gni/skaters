"""Private correction queue and transactional park moderation."""

from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.skateparks import contracts, models, repo
from app.modules.skateparks.geo import distance_km
from app.shared.time import as_utc


def _snapshot(park: models.Skatepark) -> contracts.ParkCorrectionSnapshot:
    return contracts.ParkCorrectionSnapshot.model_validate(park)


async def pending_corrections(session: AsyncSession, limit: int, before: int | None) -> list[contracts.ParkCorrectionReview]:
    report, park = models.ParkCorrectionReport, models.Skatepark
    statement = select(report, park).join(park, park.id == report.park_id).where(
        report.expires_at > datetime.now(UTC),
        park.status == models.SkateparkStatus.verified,
    )
    if before is not None:
        statement = statement.where(report.id < before)
    rows = (await session.execute(statement.order_by(report.id.desc()).limit(limit))).all()
    results = []
    for issue, listing in rows:
        original = contracts.ParkCorrectionSnapshot.model_validate(issue.park_snapshot)
        results.append(contracts.ParkCorrectionReview(
            id=issue.id, park=contracts.Skatepark.model_validate(listing),
            reported_snapshot=original, stale=original != _snapshot(listing),
            category=issue.category, note=issue.note, suggested_name=issue.suggested_name,
            suggested_latitude=issue.suggested_latitude, suggested_longitude=issue.suggested_longitude,
            created_at=as_utc(issue.created_at), expires_at=as_utc(issue.expires_at),
        ))
    return results


async def resolve_correction(session: AsyncSession, report_id: int, decision: contracts.ParkCorrectionDecision) -> int:
    report, park = models.ParkCorrectionReport, models.Skatepark
    park_id = await session.scalar(select(report.park_id).where(
        report.id == report_id, report.expires_at > datetime.now(UTC),
    ))
    if park_id is None:
        raise HTTPException(status_code=404, detail='Park correction not found')
    # Serialize core-metadata changes with new submissions and future source sync.
    # The no-op write also acquires a SQLite writer lock before checking state.
    await repo.lock_park_submission(session)
    locked = await session.execute(update(park).where(
        park.id == park_id, park.status == models.SkateparkStatus.verified,
    ).values(manual_metadata=park.manual_metadata))
    if locked.rowcount != 1:
        raise HTTPException(status_code=409, detail='Park correction is no longer available')
    listing = await session.get(park, park_id, populate_existing=True)
    issue = await session.scalar(select(report).where(
        report.id == report_id, report.park_id == park_id,
        report.expires_at > datetime.now(UTC),
    ))
    if issue is None or listing is None:
        raise HTTPException(status_code=404, detail='Park correction not found')
    # Atomically claim the immutable report by deleting it in this transaction.
    # Rollback restores it if validation fails. This avoids requiring UPDATE
    # privileges on private reports just to acquire a SELECT FOR UPDATE lock.
    claimed = await session.execute(delete(report).where(
        report.id == report_id, report.park_id == park_id,
        report.expires_at > datetime.now(UTC),
    ).execution_options(synchronize_session=False))
    if claimed.rowcount != 1:
        raise HTTPException(status_code=404, detail='Park correction not found')
    if decision.action == 'apply':
        if contracts.ParkCorrectionSnapshot.model_validate(issue.park_snapshot) != _snapshot(listing):
            raise HTTPException(status_code=409, detail='Park metadata changed since this correction was reported')
        values = decision.model_dump(exclude_none=True, exclude={'action'})
        allowed = {
            'wrong_name': {'name'},
            'wrong_location': {'latitude', 'longitude'},
            'closed_or_demolished': {'listing_state'},
            'duplicate': {'listing_state'},
        }
        if set(values) != allowed[issue.category]:
            raise HTTPException(status_code=422, detail='Correction does not match the reported category')
        if issue.category in ('closed_or_demolished', 'duplicate'):
            permitted_state = 'closed' if issue.category == 'closed_or_demolished' else 'duplicate'
            if decision.listing_state not in (permitted_state, 'active'):
                raise HTTPException(status_code=422, detail='Correction does not match the reported category')
        if all(getattr(listing, key) == value for key, value in values.items()):
            raise HTTPException(status_code=400, detail='Choose a correction that changes the listing')
        if issue.category in ('wrong_name', 'wrong_location'):
            latitude = values.get('latitude', listing.latitude)
            longitude = values.get('longitude', listing.longitude)
            name = values.get('name', listing.name)
            for candidate in await repo.AsyncSkateparkRepository(session).duplicate_candidates(latitude, longitude):
                if candidate.id == listing.id:
                    continue
                distance = distance_km(latitude, longitude, candidate.latitude, candidate.longitude)
                same_name = ' '.join(candidate.name.split()).casefold() == name.casefold()
                if distance <= 0.02 or (same_name and distance <= 0.1):
                    raise HTTPException(status_code=409, detail='A park already exists or is awaiting review at this location')
        for key, value in values.items():
            setattr(listing, key, value)
        listing.manual_metadata = True
    await session.flush()
    return park_id
