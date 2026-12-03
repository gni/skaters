from fastapi import HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

import app.shared.contracts as shared_contracts
from app.modules.auth.public import Principal
from app.modules.skateparks.public import get_favorite_parks_async as read_favorites
from app.modules.skateparks.public import remove_favorite_park_async as remove_favorite
from app.modules.skateparks.public import save_favorite_park_async as save_favorite
from app.shared.http.pagination import decode_page_id, encode_page_cursor


async def get_favorite_parks(
    response: Response,
    current_user: Principal,
    session: AsyncSession,
    limit: int = 50,
    after: str | None = None,
):
    scope, filters = "users:favorite-parks", (limit,)
    after = decode_page_id(after, current_user.id, scope, filters)
    parks = await read_favorites(session, current_user.id, limit + 1, after)
    if len(parks) > limit:
        response.headers["X-Skaters-Next-After"] = encode_page_cursor(
            current_user.id, scope, filters, (parks[limit - 1].id,)
        )
    return parks[:limit]


async def save_favorite_park(
    park_id: shared_contracts.DatabaseID,
    current_user: Principal,
    session: AsyncSession,
):
    result = await save_favorite(session, current_user.id, park_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Skatepark not found")
    await session.commit()
    return result


async def remove_favorite_park(
    park_id: shared_contracts.DatabaseID,
    current_user: Principal,
    session: AsyncSession,
):
    if await remove_favorite(session, current_user.id, park_id):
        await session.commit()
    return Response(status_code=204)
