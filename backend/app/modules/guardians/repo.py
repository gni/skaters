from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.guardians import models


async def find_invited_skater(session: AsyncSession, digest: str, now: datetime) -> int | None:
    return await session.scalar(
        select(models.GuardianLink.skater_id).where(
            models.GuardianLink.invite_digest == digest,
            models.GuardianLink.guardian_id.is_(None),
            models.GuardianLink.expires_at > now,
        )
    )


def add_link(session: AsyncSession, row: models.GuardianLink) -> None:
    session.add(row)


async def get_link(session: AsyncSession, skater_id: int) -> models.GuardianLink | None:
    return await session.get(models.GuardianLink, skater_id)


async def delete_link(session: AsyncSession, row: models.GuardianLink) -> None:
    await session.delete(row)
