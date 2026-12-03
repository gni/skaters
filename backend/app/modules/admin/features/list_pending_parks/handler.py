from fastapi import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.skateparks.contracts import Skatepark
from app.modules.skateparks.public import (
    pending_parks_async,
)
from app.shared.http.pagination import decode_page_id, encode_page_cursor


async def get_pending_skateparks(
    response: Response,
    admin: Principal,
    session: AsyncSession,
    limit: int = 50,
    before: str | None = None,
) -> list[Skatepark]:
    scope, filters = "admin:pending-skateparks", (limit,)
    before_id = decode_page_id(before, admin.id, scope, filters)
    parks = await pending_parks_async(session, limit + 1, before_id)
    if len(parks) > limit:
        response.headers["X-Skaters-Next-Before"] = encode_page_cursor(
            admin.id, scope, filters, (parks[limit - 1].id,)
        )
    return parks[:limit]
