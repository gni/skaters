from datetime import datetime
from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal, get_async_principal
from app.modules.guardians import models
from app.modules.users.public import lock_account_async
from app.shared.time import as_utc as utc

CurrentUser = Annotated[Principal, Depends(get_async_principal)]


def is_current(link: models.GuardianLink, now: datetime) -> bool:
    return link.confirmed or (
        link.expires_at is not None and utc(link.expires_at) > now
    )


async def lock_link(session: AsyncSession, skater_id: int) -> models.GuardianLink | None:
    await lock_account_async(session, skater_id)
    return await session.get(models.GuardianLink, skater_id, populate_existing=True)
