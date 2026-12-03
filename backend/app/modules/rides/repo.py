from itertools import pairwise
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

import app.modules.rides.contracts as rides_contracts
from app.modules.rides import models
from app.modules.rides.validation import haversine_distance_points
from app.shared.time import as_utc


class FreeRideRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def create(
        self, ride_in: rides_contracts.FreeRideCreate, user_id: int, owner_uuid: UUID
    ) -> models.FreeRide:
        start_time = as_utc(ride_in.start_time)
        end_time = as_utc(ride_in.end_time)
        elapsed_seconds = (end_time - start_time).total_seconds()
        duration_seconds = int(elapsed_seconds)

        total_distance_meters = 0.0
        for start, end in pairwise(ride_in.path_data):
            total_distance_meters += haversine_distance_points(
                start[0], start[1], end[0], end[1]
            )

        avg_speed_kmh = (
            total_distance_meters / elapsed_seconds * 3.6
            if elapsed_seconds > 0
            else 0.0
        )

        db_ride = models.FreeRide(
            user_id=user_id,
            user_uuid=owner_uuid,
            client_ride_id=str(ride_in.client_ride_id)
            if ride_in.client_ride_id is not None
            else None,
            title=ride_in.title,
            start_time=start_time,
            end_time=end_time,
            duration_seconds=duration_seconds,
            distance_meters=round(total_distance_meters, 2),
            average_speed_kmh=round(avg_speed_kmh, 2),
            stored_path=[],
        )
        self.db.add(db_ride)
        # Obtain the immutable database identity before encrypting. No plaintext
        # coordinates are ever flushed in the initial INSERT.
        await self.db.flush()
        db_ride.path_data = ride_in.path_data
        await self.db.flush()
        return db_ride

    async def has_reached_limit(self, owner_uuid: UUID, max_rides: int) -> bool:
        ride = models.FreeRide
        statement = (
            select(ride.id)
            .where(ride.user_uuid == owner_uuid)
            .order_by(ride.id)
            .offset(max_rides - 1)
            .limit(1)
        )
        return (await self.db.scalar(statement)) is not None

    async def get_by_client_id(
        self, owner_uuid: UUID, client_ride_id: str
    ) -> models.FreeRide | None:
        return await self.db.scalar(
            select(models.FreeRide).where(
                models.FreeRide.user_uuid == owner_uuid,
                models.FreeRide.client_ride_id == client_ride_id,
            )
        )

    async def get_page(
        self, owner_uuid: UUID, limit: int, before: int | None
    ) -> list[models.FreeRide]:
        stmt = (
            select(models.FreeRide)
            .options(defer(models.FreeRide.stored_path, raiseload=True))
            .where(models.FreeRide.user_uuid == owner_uuid)
        )
        if before is not None:
            stmt = stmt.where(models.FreeRide.id < before)
        return list(
            await self.db.scalars(stmt.order_by(models.FreeRide.id.desc()).limit(limit))
        )

    async def has_deleted_key(self, owner_uuid: UUID, client_ride_id: str) -> bool:
        return await self.db.get(models.DeletedRideKey, (owner_uuid, client_ride_id)) is not None

    async def get_owned_summary(self, ride_id: int, owner_uuid: UUID) -> models.FreeRide | None:
        return await self.db.scalar(select(models.FreeRide).options(
            defer(models.FreeRide.stored_path, raiseload=True),
        ).where(models.FreeRide.id == ride_id, models.FreeRide.user_uuid == owner_uuid))

    async def rename(self, ride: models.FreeRide, title: str | None) -> models.FreeRide:
        ride.title = title
        await self.db.flush()
        return ride

    async def delete_owned(self, ride: models.FreeRide) -> None:
        if ride.client_ride_id is not None:
            self.db.add(models.DeletedRideKey(user_uuid=ride.user_uuid, client_ride_id=ride.client_ride_id))
        await self.db.delete(ride)
        await self.db.flush()

    async def get_for_user(self, ride_id: int, owner_uuid: UUID) -> models.FreeRide | None:
        return await self.db.scalar(
            select(models.FreeRide).where(
                models.FreeRide.id == ride_id,
                models.FreeRide.user_uuid == owner_uuid,
            )
        )
