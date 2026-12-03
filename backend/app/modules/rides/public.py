"""Ride lifecycle operations within caller-owned transactions."""

from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.rides.encryption import decrypt_path
from app.modules.rides.models import DeletedRideKey, FreeRide
from app.shared.privacy_export import ExportBudget


async def erase_account_rides_async(session: AsyncSession, user_id: int, owner_uuid: UUID) -> None:
    await session.execute(delete(FreeRide).where(FreeRide.user_id == user_id))
    await session.execute(delete(DeletedRideKey).where(DeletedRideKey.user_uuid == owner_uuid))


async def export_deleted_ride_keys_async(session: AsyncSession, owner_uuid: UUID, budget: ExportBudget) -> list[dict]:
    """Disclose the minimal retry identifiers retained after ride deletion."""
    return await budget.collect(session, select(
        DeletedRideKey.client_ride_id,
    ).where(DeletedRideKey.user_uuid == owner_uuid).order_by(DeletedRideKey.client_ride_id))


async def export_account_rides_async(session: AsyncSession, user_id: int, owner_uuid: UUID, budget: ExportBudget) -> list[dict]:
    def restore_path(record: dict) -> dict:
        record["path_data"] = decrypt_path(record["path_data"], owner_uuid, record["id"])
        return record

    return await budget.collect(session, select(
        FreeRide.id, FreeRide.title, FreeRide.start_time, FreeRide.end_time,
        FreeRide.duration_seconds, FreeRide.distance_meters, FreeRide.average_speed_kmh,
        FreeRide.stored_path.label("path_data"), FreeRide.client_ride_id,
    ).where(FreeRide.user_uuid == owner_uuid, FreeRide.user_id == user_id).order_by(FreeRide.id), transform=restore_path)
