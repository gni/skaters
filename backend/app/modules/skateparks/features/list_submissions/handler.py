from fastapi import HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.skateparks.contracts import Skatepark
from app.modules.skateparks.repo import AsyncSkateparkRepository, require_owner_uuid_async
from app.shared.http.pagination import decode_page_id, encode_page_cursor


async def get_my_submissions(
    response: Response,
    current_user: Principal,
    session: AsyncSession,
    limit: int = 50,
    before: str | None = None,
) -> list[Skatepark]:
    owner_uuid = await require_owner_uuid_async(session, current_user.id)
    if owner_uuid != current_user.stable_id:
        raise HTTPException(status_code=401, detail="Account unavailable")
    scope, filters = "skateparks:my-submissions", (limit,)
    before_id = decode_page_id(before, current_user.id, scope, filters)
    parks = await AsyncSkateparkRepository(session).get_submissions(owner_uuid, limit + 1, before_id)
    response.headers["Cache-Control"] = "private, no-store"
    if len(parks) > limit:
        response.headers["X-Skaters-Next-Before"] = encode_page_cursor(
            current_user.id, scope, filters, (parks[limit - 1].id,)
        )
    return [Skatepark.model_validate(park) for park in parks[:limit]]
