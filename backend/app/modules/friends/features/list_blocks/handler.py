from fastapi import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.friends import async_repo as repo
from app.modules.users.public import get_public_profiles_async
from app.shared.http.pagination import decode_page_id, encode_page_cursor


async def list_blocked_accounts(
    response: Response,
    current_user: Principal,
    session: AsyncSession,
    limit: int = 50,
    after: str | None = None,
):
    scope, filters = "friends:blocks", (limit,)
    after = decode_page_id(after, current_user.id, scope, filters)
    if current_user.is_youth:
        return []
    account_ids = await repo.list_blocked_ids(session, current_user.id, limit, after)
    if len(account_ids) > limit:
        response.headers["X-Skaters-Next-After"] = encode_page_cursor(
            current_user.id, scope, filters, (account_ids[limit - 1],)
        )
    profiles = await get_public_profiles_async(session, set(account_ids[:limit]))
    return [profiles[user_id] for user_id in account_ids[:limit] if user_id in profiles]
