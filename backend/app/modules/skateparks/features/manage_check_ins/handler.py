from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.guardians.public import clear_shared_check_in_async
from app.modules.skateparks.check_in_ownership import lock_check_in_owner
from app.modules.skateparks.contracts import CheckIn, CheckInPage
from app.modules.skateparks.repo import AsyncSkateparkRepository, get_check_in_async, require_owner_uuid_async
from app.modules.users.public import reconcile_removed_check_in_async
from app.shared.http.pagination import decode_page_id, encode_page_cursor
from app.shared.time import as_utc


async def list_check_ins(park_id: int, limit: int, before: str | None, principal: Principal, session: AsyncSession) -> CheckInPage:
    scope, filters = 'skateparks:individual-visits', (park_id, limit)
    before_id = decode_page_id(before, principal.id, scope, filters)
    if await require_owner_uuid_async(session, principal.id) != principal.stable_id:
        raise HTTPException(status_code=401, detail='Account unavailable')
    visits = await AsyncSkateparkRepository(session).get_owned_check_ins(principal.stable_id, park_id, limit + 1, before_id)
    return CheckInPage(
        items=[CheckIn.model_validate(visit) for visit in visits[:limit]],
        next_before=encode_page_cursor(principal.id, scope, filters, (visits[limit - 1].id,)) if len(visits) > limit else None,
    )


async def remove_check_in(check_in_uuid: UUID, request: Request, principal: Principal, session: AsyncSession) -> None:
    try:
        profile = await lock_check_in_owner(request, session, principal)
        visit = await get_check_in_async(session, principal.stable_id, check_in_uuid)
        if visit is None or visit.user_id != principal.id:
            raise HTTPException(status_code=404, detail='Check-in not found')
        repository = AsyncSkateparkRepository(session)
        latest = await repository.get_latest_remaining_check_in(principal.stable_id, check_in_uuid)
        now = datetime.now(UTC)
        # Preserve only a short time-based cooldown, never the removed location.
        deadlines = [as_utc(profile.check_in_cooldown_until)] if profile.check_in_cooldown_until is not None else []
        if visit.timestamp is not None:
            deadlines.append(as_utc(visit.timestamp) + timedelta(minutes=5))
        cooldown_until = max((deadline for deadline in deadlines if deadline > now), default=None)
        await reconcile_removed_check_in_async(
            session, principal.id, latest.id if latest else None,
            latest.stable_id if latest else None, cooldown_until,
        )
        await clear_shared_check_in_async(session, principal.stable_id, check_in_uuid)
        await repository.remove_check_in(visit)
        await session.commit()
    except Exception:
        await session.rollback()
        raise
