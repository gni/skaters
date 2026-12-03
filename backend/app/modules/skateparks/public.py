"""Park moderation operations; the caller owns authorization and the transaction."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import delete, func, select, tuple_, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Load, Session, joinedload

import app.modules.skateparks.contracts as skateparks_contracts
from app.modules.skateparks.models import (
    CheckIn,
    FavoritePark,
    LogbookVisit,
    ParkConditionReport,
    ParkCorrectionReport,
    Skatepark,
    SkateparkStatus,
)
from app.shared.privacy_export import ExportBudget
from app.modules.skateparks.corrections import pending_corrections, resolve_correction
from app.modules.skateparks.source_sync import sync_official_park_batch

from app.modules.skateparks.repo import (
    AsyncSkateparkRepository,
    require_owner_uuid,
    require_owner_uuid_async,
)


async def export_account_park_data_async(session: AsyncSession, user_id: int, owner_uuid: UUID, budget: ExportBudget) -> dict:
    return {
        "check_ins": await budget.collect(session, select(
            CheckIn.stable_id, CheckIn.skatepark_id, Skatepark.name.label("park_name"), CheckIn.timestamp,
        ).join(Skatepark, Skatepark.id == CheckIn.skatepark_id).where(
            CheckIn.user_uuid == owner_uuid, CheckIn.user_id == user_id,
        ).order_by(CheckIn.id)),
        "logbook_visits": await budget.collect(session, select(
            LogbookVisit.skatepark_id, Skatepark.name.label("park_name"),
            LogbookVisit.visit_count, LogbookVisit.first_visit, LogbookVisit.last_visit,
        ).join(Skatepark, Skatepark.id == LogbookVisit.skatepark_id).where(
            LogbookVisit.user_uuid == owner_uuid, LogbookVisit.user_id == user_id,
        ).order_by(LogbookVisit.skatepark_id)),
        "favorite_parks": await budget.collect(session, select(
            FavoritePark.park_id, Skatepark.name.label("park_name"),
        ).join(Skatepark, Skatepark.id == FavoritePark.park_id).where(
            FavoritePark.user_uuid == owner_uuid, FavoritePark.user_id == user_id,
        ).order_by(FavoritePark.park_id)),
        "park_submissions": await budget.collect(session, select(
            Skatepark.id, Skatepark.name, Skatepark.country_code, Skatepark.latitude,
            Skatepark.longitude, Skatepark.status, Skatepark.created_at,
        ).where(Skatepark.created_by_user_uuid == owner_uuid, Skatepark.created_by_user_id == user_id).order_by(Skatepark.id)),
        "park_correction_reports": await budget.collect(session, select(
            ParkCorrectionReport.park_id, ParkCorrectionReport.category, ParkCorrectionReport.note,
            ParkCorrectionReport.suggested_name, ParkCorrectionReport.suggested_latitude,
            ParkCorrectionReport.suggested_longitude, ParkCorrectionReport.park_snapshot,
            ParkCorrectionReport.created_at, ParkCorrectionReport.expires_at,
        ).where(ParkCorrectionReport.user_uuid == owner_uuid, ParkCorrectionReport.user_id == user_id).order_by(ParkCorrectionReport.id)),
        "condition_reports": await budget.collect(session, select(
            ParkConditionReport.park_id, ParkConditionReport.category, ParkConditionReport.observation,
            ParkConditionReport.observed_at, ParkConditionReport.expires_at,
        ).where(ParkConditionReport.user_uuid == owner_uuid, ParkConditionReport.user_id == user_id).order_by(
            ParkConditionReport.park_id, ParkConditionReport.category,
        )),
    }


async def erase_account_park_data_async(session: AsyncSession, user_id: int) -> None:
    """Erase personal park activity and retain verified public contributions."""
    for model in (FavoritePark, LogbookVisit, ParkConditionReport, ParkCorrectionReport, CheckIn):
        await session.execute(delete(model).where(model.user_id == user_id))
    await session.execute(delete(Skatepark).where(
        Skatepark.created_by_user_id == user_id,
        Skatepark.status == SkateparkStatus.pending,
    ))
    await session.execute(update(Skatepark).where(
        Skatepark.created_by_user_id == user_id,
        Skatepark.status == SkateparkStatus.verified,
    ).values(created_by_user_id=None, created_by_user_uuid=None))


def purge_expired_conditions(session: Session, cutoff: datetime) -> None:
    session.execute(delete(ParkConditionReport).where(ParkConditionReport.expires_at <= cutoff))
    session.execute(delete(ParkCorrectionReport).where(ParkCorrectionReport.expires_at <= cutoff))


@dataclass(frozen=True, slots=True)
class CheckInSnapshot:
    id: int
    park_name: str
    timestamp: datetime
    stable_id: UUID


async def get_owned_check_in_async(
    session: AsyncSession, user_id: int, check_in_id: int
) -> CheckInSnapshot | None:
    result = await session.execute(
        select(CheckIn.id, Skatepark.name, CheckIn.timestamp, CheckIn.stable_id)
        .join(Skatepark, Skatepark.id == CheckIn.skatepark_id)
        .where(
            CheckIn.id == check_in_id,
            CheckIn.user_uuid == await require_owner_uuid_async(session, user_id),
        )
    )
    row = result.one_or_none()
    if row is None or row.timestamp is None:
        return None
    return CheckInSnapshot(row.id, row.name, row.timestamp, row.stable_id)


def get_owned_check_in(
    session: Session, user_id: int, check_in_id: int
) -> CheckInSnapshot | None:
    check_in = session.scalar(
        select(CheckIn)
        .where(CheckIn.id == check_in_id, CheckIn.user_id == user_id)
        .options(
            joinedload(CheckIn.skatepark).raiseload("*"), Load(CheckIn).raiseload("*")
        )
    )
    if check_in is None or check_in.timestamp is None or check_in.skatepark is None:
        return None
    return CheckInSnapshot(check_in.id, check_in.skatepark.name, check_in.timestamp, check_in.stable_id)


def get_owned_check_ins(
    session: Session, keys: set[tuple[int, int]]
) -> dict[tuple[int, int], CheckInSnapshot]:
    if not keys:
        return {}
    from sqlalchemy import tuple_

    rows = session.execute(
        select(CheckIn.user_id, CheckIn.id, Skatepark.name, CheckIn.timestamp, CheckIn.stable_id)
        .join(Skatepark, Skatepark.id == CheckIn.skatepark_id)
        .where(tuple_(CheckIn.user_id, CheckIn.id).in_(keys))
    )
    return {
        (user_id, check_in_id): CheckInSnapshot(check_in_id, park_name, timestamp, stable_id)
        for user_id, check_in_id, park_name, timestamp, stable_id in rows
        if timestamp is not None
    }


def get_park_activity(
    session: Session, user_id: int, ids: list[int]
) -> skateparks_contracts.ParkActivity:
    counts = dict(
        session.execute(
            select(CheckIn.skatepark_id, func.count())
            .where(CheckIn.user_id == user_id, CheckIn.skatepark_id.in_(ids))
            .group_by(CheckIn.skatepark_id)
        )
        .tuples()
        .all()
    )
    favorites = list(
        session.scalars(
            select(FavoritePark.park_id)
            .join(Skatepark, Skatepark.id == FavoritePark.park_id)
            .where(
                FavoritePark.user_id == user_id,
                FavoritePark.park_id.in_(ids),
                Skatepark.status == SkateparkStatus.verified,
            )
            .order_by(FavoritePark.park_id)
        )
    )
    return skateparks_contracts.ParkActivity(visit_counts=counts, favorite_ids=favorites)


def get_favorite_parks(
    session: Session, user_id: int, limit: int, after: int | None
) -> list[skateparks_contracts.Skatepark]:
    statement = (
        select(Skatepark)
        .join(FavoritePark, FavoritePark.park_id == Skatepark.id)
        .where(
            FavoritePark.user_id == user_id,
            Skatepark.status == SkateparkStatus.verified,
        )
    )
    if after is not None:
        statement = statement.where(FavoritePark.park_id > after)
    return [
        skateparks_contracts.Skatepark.model_validate(park)
        for park in session.scalars(
            statement.order_by(FavoritePark.park_id).limit(limit)
        )
    ]


def save_favorite_park(
    session: Session, user_id: int, park_id: int
) -> skateparks_contracts.Skatepark | None:
    park = session.scalar(
        select(Skatepark)
        .where(Skatepark.id == park_id, Skatepark.status == SkateparkStatus.verified)
        .with_for_update(read=True)
    )
    if park is None:
        return None
    owner_uuid = require_owner_uuid(session, user_id)
    key = (user_id, park_id)
    existing = session.get(FavoritePark, key)
    if existing is None:
        try:
            with session.begin_nested():
                session.add(FavoritePark(user_id=user_id, user_uuid=owner_uuid, park_id=park_id))
        except IntegrityError:
            existing = session.get(FavoritePark, key)
            if existing is None:
                raise
    if existing is not None and existing.user_uuid != owner_uuid:
        raise HTTPException(status_code=503, detail="Favorite ownership unavailable")
    return skateparks_contracts.Skatepark.model_validate(park)


def remove_favorite_park(session: Session, user_id: int, park_id: int) -> bool:
    owner_uuid = require_owner_uuid(session, user_id)
    favorite = session.get(FavoritePark, (user_id, park_id))
    if favorite is None or favorite.user_uuid != owner_uuid:
        return False
    session.delete(favorite)
    return True


async def verified_park_matches_async(
    session: AsyncSession, points: set[tuple[float, float]]
) -> dict[tuple[float, float], tuple[int, str] | None]:
    """Resolve exact public park coordinates without guessing from proximity."""
    matches: dict[tuple[float, float], tuple[int, str] | None] = {}
    coordinates = sorted(points)
    for offset in range(0, len(coordinates), 500):
        rows = await session.execute(
            select(Skatepark.latitude, Skatepark.longitude, Skatepark.id, Skatepark.name)
            .where(
                Skatepark.status == SkateparkStatus.verified,
                tuple_(Skatepark.latitude, Skatepark.longitude).in_(coordinates[offset:offset + 500]),
            )
        )
        for latitude, longitude, park_id, name in rows:
            point = (latitude, longitude)
            matches[point] = None if point in matches else (park_id, name)
    return matches


async def pending_parks_async(
    session: AsyncSession, limit: int, before: int | None
) -> list[skateparks_contracts.Skatepark]:
    parks = await AsyncSkateparkRepository(session).get_page_by_status(
        SkateparkStatus.pending, limit, before
    )
    return [skateparks_contracts.Skatepark.model_validate(park) for park in parks]


async def approve_pending_park_async(
    session: AsyncSession,
    park_id: int,
    metadata: skateparks_contracts.ParkApprovalMetadata | None,
) -> tuple[skateparks_contracts.Skatepark, bool]:
    """Apply validated metadata and approval within the same transaction."""
    from app.modules.skateparks.geo import distance_km
    from app.modules.skateparks.repo import lock_park_submission

    await lock_park_submission(session)
    # Claim only a pending listing. Concurrent approval or rejection cannot
    # overwrite an already reviewed park.
    locked = await session.execute(update(Skatepark).where(
        Skatepark.id == park_id,
        Skatepark.status == SkateparkStatus.pending,
    ).values(manual_metadata=Skatepark.manual_metadata))
    park = await session.get(Skatepark, park_id, populate_existing=True)
    if park is None:
        raise HTTPException(status_code=404, detail='Skatepark not found')
    if locked.rowcount != 1:
        raise HTTPException(status_code=409, detail='Park is no longer awaiting review')
    values = metadata.model_dump() if metadata is not None else {
        'name': park.name, 'country_code': park.country_code,
        'latitude': park.latitude, 'longitude': park.longitude,
    }
    repository = AsyncSkateparkRepository(session)
    for candidate in await repository.duplicate_candidates(values['latitude'], values['longitude']):
        if candidate.id == park_id:
            continue
        distance = distance_km(values['latitude'], values['longitude'], candidate.latitude, candidate.longitude)
        same_name = ' '.join(candidate.name.split()).casefold() == ' '.join(values['name'].split()).casefold()
        if distance <= 0.02 or (same_name and distance <= 0.1):
            raise HTTPException(status_code=409, detail='A park already exists or is awaiting review at this location')
    changed = any(getattr(park, field) != value for field, value in values.items())
    if changed:
        for field, value in values.items():
            setattr(park, field, value)
        park.manual_metadata = True
    park.status = SkateparkStatus.verified
    await session.flush()
    return skateparks_contracts.Skatepark.model_validate(park), changed


async def delete_pending_park_async(
    session: AsyncSession, park_id: int
) -> bool:
    result = await session.execute(
        delete(Skatepark).where(
            Skatepark.id == park_id,
            Skatepark.status == SkateparkStatus.pending,
            ~select(CheckIn.id).where(CheckIn.skatepark_id == park_id).exists(),
        )
    )
    return bool(result.rowcount)


async def get_logbook_async(
    session: AsyncSession, user_id: int, limit: int,
    before: tuple[datetime, int] | None,
) -> list[skateparks_contracts.LogbookEntry]:
    owner_uuid = await require_owner_uuid_async(session, user_id)
    entries = await AsyncSkateparkRepository(session).get_logbook(
        owner_uuid, limit, before
    )
    return [skateparks_contracts.LogbookEntry.model_validate(entry) for entry in entries]


async def get_park_activity_async(
    session: AsyncSession, user_id: int, ids: list[int]
) -> skateparks_contracts.ParkActivity:
    owner_uuid = await require_owner_uuid_async(session, user_id)
    result = await session.execute(
        select(CheckIn.skatepark_id, func.count())
        .where(CheckIn.user_uuid == owner_uuid, CheckIn.skatepark_id.in_(ids))
        .group_by(CheckIn.skatepark_id)
    )
    counts = dict(result.tuples().all())
    favorites = await session.scalars(
        select(FavoritePark.park_id)
        .join(Skatepark, Skatepark.id == FavoritePark.park_id)
        .where(
            FavoritePark.user_uuid == owner_uuid,
            FavoritePark.park_id.in_(ids),
            Skatepark.status == SkateparkStatus.verified,
        )
        .order_by(FavoritePark.park_id)
    )
    return skateparks_contracts.ParkActivity(
        visit_counts=counts, favorite_ids=list(favorites)
    )


async def get_favorite_parks_async(
    session: AsyncSession, user_id: int, limit: int, after: int | None
) -> list[skateparks_contracts.Skatepark]:
    statement = (
        select(Skatepark)
        .join(FavoritePark, FavoritePark.park_id == Skatepark.id)
        .where(
            FavoritePark.user_id == user_id,
            FavoritePark.user_uuid == await require_owner_uuid_async(session, user_id),
            Skatepark.status == SkateparkStatus.verified,
        )
    )
    if after is not None:
        statement = statement.where(FavoritePark.park_id > after)
    parks = await session.scalars(
        statement.order_by(FavoritePark.park_id).limit(limit)
    )
    return [skateparks_contracts.Skatepark.model_validate(park) for park in parks]


async def save_favorite_park_async(
    session: AsyncSession, user_id: int, park_id: int
) -> skateparks_contracts.Skatepark | None:
    park = await session.scalar(
        select(Skatepark)
        .where(Skatepark.id == park_id, Skatepark.status == SkateparkStatus.verified)
        .with_for_update(read=True)
    )
    if park is None:
        return None
    owner_uuid = await require_owner_uuid_async(session, user_id)
    key = (user_id, park_id)
    existing = await session.get(FavoritePark, key)
    if existing is None:
        try:
            async with session.begin_nested():
                session.add(FavoritePark(user_id=user_id, user_uuid=owner_uuid, park_id=park_id))
        except IntegrityError:
            existing = await session.get(FavoritePark, key)
            if existing is None:
                raise
    if existing is not None and existing.user_uuid != owner_uuid:
        raise HTTPException(status_code=503, detail="Favorite ownership unavailable")
    return skateparks_contracts.Skatepark.model_validate(park)


async def remove_favorite_park_async(
    session: AsyncSession, user_id: int, park_id: int
) -> bool:
    owner_uuid = await require_owner_uuid_async(session, user_id)
    favorite = await session.get(FavoritePark, (user_id, park_id))
    if favorite is None or favorite.user_uuid != owner_uuid:
        return False
    await session.delete(favorite)
    return True
