from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.location.async_repo import AsyncLocationRepository


async def get_users_viewing_my_location(current_user: Principal, session: AsyncSession):
    if current_user.is_youth:
        return []
    return await AsyncLocationRepository(session).get_active_shares_by_sharer(
        sharer_id=current_user.id
    )
