from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.skateparks.public import get_park_activity_async as read_park_activity


async def get_park_activity(
    current_user: Principal,
    session: AsyncSession,
    park_id: list[int],
):
    return await read_park_activity(session, current_user.id, sorted(set(park_id)))
