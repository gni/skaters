"""Asynchronous location-sharing persistence."""

from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.location.contracts as location_contracts
from app.modules.location import models
from app.modules.users.public import get_account_uuids_async, get_public_profiles_async


class AsyncLocationRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def find_active_share(
        self, sharer_id: int, viewer_id: int
    ) -> models.LocationShare | None:
        identities = await get_account_uuids_async(self.db, {sharer_id, viewer_id})
        if sharer_id not in identities or viewer_id not in identities:
            return None
        result = await self.db.execute(
            select(models.LocationShare).where(
                models.LocationShare.sharer_id == sharer_id,
                models.LocationShare.sharer_uuid == identities[sharer_id],
                models.LocationShare.viewer_id == viewer_id,
                models.LocationShare.viewer_uuid == identities[viewer_id],
                models.LocationShare.expires_at > datetime.now(UTC),
            )
        )
        return result.scalar_one_or_none()

    async def create_share(self, sharer_id: int, viewer_id: int) -> models.LocationShare:
        identities = await get_account_uuids_async(self.db, {sharer_id, viewer_id})
        if sharer_id not in identities or viewer_id not in identities:
            raise HTTPException(status_code=404, detail="User not found")
        share = models.LocationShare(
            sharer_id=sharer_id,
            sharer_uuid=identities[sharer_id],
            viewer_id=viewer_id,
            viewer_uuid=identities[viewer_id],
        )
        self.db.add(share)
        await self.db.flush()
        return share

    async def describe_share(self, share: models.LocationShare) -> location_contracts.LocationShare:
        profiles = await get_public_profiles_async(self.db, {share.viewer_id})
        return location_contracts.LocationShare(
            id=share.id, viewer=profiles[share.viewer_id], expires_at=share.expires_at
        )

    async def get_active_shares_by_sharer(
        self, sharer_id: int
    ) -> list[location_contracts.LocationShare]:
        shares = list(await self.db.scalars(
            select(models.LocationShare).where(
                models.LocationShare.sharer_id == sharer_id,
                models.LocationShare.expires_at > datetime.now(UTC),
            )
        ))
        identities = await get_account_uuids_async(self.db, {sharer_id} | {share.viewer_id for share in shares})
        shares = [
            share for share in shares
            if sharer_id in identities and share.viewer_id in identities
            and share.sharer_uuid == identities[sharer_id]
            and share.viewer_uuid == identities[share.viewer_id]
        ]
        profiles = await get_public_profiles_async(
            self.db, {share.viewer_id for share in shares}
        )
        return [
            location_contracts.LocationShare(
                id=share.id,
                viewer=profiles[share.viewer_id],
                expires_at=share.expires_at,
            )
            for share in shares if share.viewer_id in profiles
        ]

    async def get_viewers(self, sharer_id: int) -> list[int]:
        return list(await self.db.scalars(
            select(models.LocationShare.viewer_id).where(
                models.LocationShare.sharer_id == sharer_id,
                models.LocationShare.expires_at > datetime.now(UTC),
            )
        ))

    async def revoke_share(self, sharer_id: int, viewer_id: int) -> None:
        await self.db.execute(
            delete(models.LocationShare).where(
                models.LocationShare.sharer_id == sharer_id,
                models.LocationShare.viewer_id == viewer_id,
            )
        )
        await self.db.flush()


async def find_share(
    session: AsyncSession, sharer_id: int, viewer_id: int
) -> models.LocationShare | None:
    identities = await get_account_uuids_async(session, {sharer_id, viewer_id})
    if sharer_id not in identities or viewer_id not in identities:
        return None
    return await session.scalar(
        select(models.LocationShare).where(
            models.LocationShare.sharer_id == sharer_id,
            models.LocationShare.sharer_uuid == identities[sharer_id],
            models.LocationShare.viewer_id == viewer_id,
            models.LocationShare.viewer_uuid == identities[viewer_id],
        )
    )
