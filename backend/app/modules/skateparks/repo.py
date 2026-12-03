from datetime import datetime
from math import cos, radians
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import and_, case, delete, func, literal, literal_column, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, joinedload

import app.modules.skateparks.contracts as skateparks_contracts
from app.modules.skateparks import models
from app.modules.users.public import (
    get_active_account_uuid,
    get_active_account_uuid_async,
    record_park_check_in_async,
    record_park_submission_async,
)


def require_owner_uuid(session: Session, user_id: int) -> UUID:
    identity = get_active_account_uuid(session, user_id)
    if identity is None:
        raise HTTPException(status_code=401, detail="Account unavailable")
    return identity


async def require_owner_uuid_async(session: AsyncSession, user_id: int) -> UUID:
    identity = await get_active_account_uuid_async(session, user_id)
    if identity is None:
        raise HTTPException(status_code=401, detail="Account unavailable")
    return identity


class AsyncSkateparkRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get(self, park_id: int) -> models.Skatepark | None:
        return await self.db.get(models.Skatepark, park_id)

    async def search_verified(self, query: str, limit: int) -> list[models.Skatepark]:
        park = models.Skatepark
        postgres = self.db.get_bind().dialect.name == 'postgresql'
        normalize_name = func.skateparks.normalize_park_search if postgres else func.normalize_park_search
        name = normalize_name(park.name)
        normalized_query = normalize_name(literal(query))
        # Escape LIKE metacharacters after normalization. All user input stays
        # bound as parameters, including percent, underscore and escape itself.
        escaped = func.replace(func.replace(func.replace(normalized_query, '!', '!!'), '%', '!%'), '_', '!_')
        prefix = func.concat(escaped, '%') if postgres else escaped.op('||')('%')
        contains = func.concat('%', escaped, '%') if postgres else literal('%').op('||')(prefix)
        rank = case((name == normalized_query, 0), (name.like(prefix, escape='!'), 1), else_=2)
        # The fixed predicate also allows PostgreSQL to use the partial index
        # with generic prepared plans; it contains no user-controlled text.
        verified = park.status == literal_column("'verified'")
        statement = select(park).where(verified, name.like(contains, escape='!')).order_by(rank, name, park.id).limit(limit)
        return list(await self.db.scalars(statement))

    async def get_verified_for_check_in(self, park_id: int) -> models.Skatepark | None:
        # Coordinate and listing-state corrections must not race a new visit.
        park = models.Skatepark
        return await self.db.scalar(select(park).where(
            park.id == park_id, park.status == models.SkateparkStatus.verified,
        ).with_for_update(read=True).execution_options(populate_existing=True))

    async def get_verified_by_id(self, park_id: int) -> models.Skatepark | None:
        park = models.Skatepark
        return await self.db.scalar(select(park).where(
            park.id == park_id,
            park.status == models.SkateparkStatus.verified,
        ))

    async def get_verified(
        self,
        limit: int,
        before: int | None,
        bounds: tuple[float, float, float, float] | None,
        country_code: str | None = None,
    ) -> list[models.Skatepark]:
        park = models.Skatepark
        stmt = select(park).where(park.status == models.SkateparkStatus.verified)
        if country_code is not None:
            stmt = stmt.where(park.country_code == country_code)
        if before is not None:
            stmt = stmt.where(park.id < before)
        if bounds is not None:
            south, west, north, east = bounds
            stmt = stmt.where(park.latitude.between(south, north))
            if west <= east:
                stmt = stmt.where(park.longitude.between(west, east))
            else:
                stmt = stmt.where(or_(park.longitude >= west, park.longitude <= east))
        return list(await self.db.scalars(stmt.order_by(park.id.desc()).limit(limit)))

    async def get_submissions(
        self, owner_uuid: UUID, limit: int, before: int | None
    ) -> list[models.Skatepark]:
        park = models.Skatepark
        stmt = select(park).where(park.created_by_user_uuid == owner_uuid)
        if before is not None:
            stmt = stmt.where(park.id < before)
        return list(await self.db.scalars(stmt.order_by(park.id.desc()).limit(limit)))

    async def has_pending_submission_limit(self, owner_uuid: UUID, limit: int) -> bool:
        park = models.Skatepark
        return (
            await self.db.scalar(
                select(park.id)
                .where(
                    park.created_by_user_uuid == owner_uuid,
                    park.status == models.SkateparkStatus.pending,
                )
                .offset(limit - 1)
                .limit(1)
            )
            is not None
        )

    async def duplicate_candidates(self, latitude: float, longitude: float):
        park = models.Skatepark
        latitude_margin = 0.001  # Approximately 111 meters; covers the 100m name rule.
        longitude_margin = latitude_margin / max(
            cos(radians(min(90.0, abs(latitude) + latitude_margin))), 1e-6
        )
        statement = select(park).where(
            park.status.in_(
                (models.SkateparkStatus.pending, models.SkateparkStatus.verified)
            ),
            park.latitude.between(
                max(-90.0, latitude - latitude_margin),
                min(90.0, latitude + latitude_margin),
            ),
        )
        if longitude_margin < 180.0:
            west, east = longitude - longitude_margin, longitude + longitude_margin
            if west < -180.0:
                statement = statement.where(
                    or_(park.longitude >= west + 360.0, park.longitude <= east)
                )
            elif east > 180.0:
                statement = statement.where(
                    or_(park.longitude >= west, park.longitude <= east - 360.0)
                )
            else:
                statement = statement.where(park.longitude.between(west, east))
        return list(await self.db.scalars(statement))

    async def create(
        self, park: skateparks_contracts.SkateparkCreate, user_id: int, owner_uuid: UUID, *, now: datetime
    ) -> models.Skatepark:
        db_park = models.Skatepark(
            **park.model_dump(),
            created_by_user_id=user_id,
            created_by_user_uuid=owner_uuid,
            status=models.SkateparkStatus.pending,
        )
        self.db.add(db_park)
        await record_park_submission_async(self.db, user_id, now)
        await self.db.flush()
        return db_park

    async def create_check_in(
        self, user_id: int, owner_uuid: UUID, park: models.Skatepark, now: datetime
    ) -> models.CheckIn:
        check_in = models.CheckIn(
            user_id=user_id,
            user_uuid=owner_uuid,
            skatepark_id=park.id,
            timestamp=now,
        )
        self.db.add(check_in)
        await self.db.flush()

        await record_park_check_in_async(self.db, user_id, check_in.id, check_in.stable_id)
        return check_in

    async def get_owned_check_ins(self, owner_uuid: UUID, park_id: int, limit: int, before_id: int | None) -> list[models.CheckIn]:
        visit = models.CheckIn
        statement = select(visit).where(visit.user_uuid == owner_uuid, visit.skatepark_id == park_id)
        if before_id is not None:
            statement = statement.where(visit.id < before_id)
        return list(await self.db.scalars(statement.order_by(visit.id.desc()).limit(limit)))

    async def get_latest_remaining_check_in(self, owner_uuid: UUID, removed_uuid: UUID) -> models.CheckIn | None:
        visit = models.CheckIn
        return await self.db.scalar(select(visit).where(
            visit.user_uuid == owner_uuid, visit.stable_id != removed_uuid,
        ).order_by(visit.timestamp.desc().nulls_last(), visit.id.desc()).limit(1))

    async def remove_check_in(self, check_in: models.CheckIn) -> None:
        owner_uuid, user_id, park_id = check_in.user_uuid, check_in.user_id, check_in.skatepark_id
        await self.db.delete(check_in)
        await self.db.flush()
        visit = models.CheckIn
        count, first, last = (await self.db.execute(select(
            func.count(visit.id), func.min(visit.timestamp), func.max(visit.timestamp),
        ).where(visit.user_uuid == owner_uuid, visit.skatepark_id == park_id))).one()
        aggregate = models.LogbookVisit
        owned = (aggregate.user_uuid == owner_uuid, aggregate.user_id == user_id, aggregate.skatepark_id == park_id)
        if count == 0:
            await self.db.execute(delete(aggregate).where(*owned))
        else:
            if first is None or last is None:
                raise HTTPException(status_code=503, detail='Check-in history unavailable')
            changed = await self.db.execute(update(aggregate).where(*owned).values(
                visit_count=count, first_visit=first, last_visit=last,
            ))
            if changed.rowcount != 1:
                raise HTTPException(status_code=503, detail='Check-in history unavailable')
        await self.db.flush()

    async def get_page_by_status(
        self, status: models.SkateparkStatus, limit: int, before: int | None
    ) -> list[models.Skatepark]:
        park = models.Skatepark
        stmt = select(park).where(park.status == status)
        if before is not None:
            stmt = stmt.where(park.id < before)
        return list(await self.db.scalars(stmt.order_by(park.id.desc()).limit(limit)))

    async def update_status(
        self, park: models.Skatepark, status: models.SkateparkStatus
    ) -> models.Skatepark:
        park.status = status
        self.db.add(park)
        await self.db.flush()
        return park

    async def get_logbook(
        self, owner_uuid: UUID, limit: int, before: tuple[datetime, int] | None
    ) -> list[dict]:
        visits = models.LogbookVisit
        park = models.Skatepark
        stmt = (
            select(
                park,
                visits.first_visit,
                visits.last_visit,
                visits.visit_count.label("total_visits"),
            )
            .join(
                visits,
                visits.skatepark_id == park.id,
            )
            .where(visits.user_uuid == owner_uuid)
        )
        if before is not None:
            last_visit, park_id = before
            stmt = stmt.where(
                visits.last_visit <= last_visit,
                or_(
                    visits.last_visit < last_visit,
                    and_(
                        visits.last_visit == last_visit, visits.skatepark_id > park_id
                    ),
                ),
            )
        results = await self.db.execute(
            stmt.order_by(visits.last_visit.desc(), visits.skatepark_id).limit(limit)
        )
        return [
            {
                "park": park,
                "first_visit": first_visit,
                "last_visit": last_visit,
                "total_visits": total_visits,
            }
            for park, first_visit, last_visit, total_visits in results
        ]


def get_check_in(session: Session, check_in_id: int) -> models.CheckIn | None:
    return session.get(models.CheckIn, check_in_id)


async def get_check_in_async(
    session: AsyncSession, owner_uuid: UUID, check_in_uuid: UUID
) -> models.CheckIn | None:
    return await session.scalar(
        select(models.CheckIn)
        .where(
            models.CheckIn.stable_id == check_in_uuid,
            models.CheckIn.user_uuid == owner_uuid,
        )
        .options(joinedload(models.CheckIn.skatepark))
    )


async def lock_park_submission(session: AsyncSession) -> None:
    if session.get_bind().dialect.name == "postgresql":
        await session.scalar(select(func.pg_advisory_xact_lock(6001962758597263698)))
    # SQLite serializes database writers. The caller already acquires a
    # profile-row write lock before checking for duplicate submissions.

