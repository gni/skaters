from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.rides.contracts as rides_contracts
from app.modules.auth.public import Principal
from app.modules.rides.ownership import require_active_owner
from app.modules.rides.repo import FreeRideRepository
from app.shared.http.pagination import decode_page_id, encode_page_cursor


async def get_user_rides(
    current_user: Principal,
    session: AsyncSession,
    limit: int = 20,
    before: str | None = None,
) -> rides_contracts.FreeRidePage:
    scope, filters = "rides:history", (limit,)
    before_id = decode_page_id(before, current_user.id, scope, filters)
    await require_active_owner(session, current_user)
    rides = await FreeRideRepository(session).get_page(
        current_user.stable_id, limit + 1, before_id
    )
    return rides_contracts.FreeRidePage(
        items=[rides_contracts.FreeRideSummary.model_validate(ride) for ride in rides[:limit]],
        next_before=(
            encode_page_cursor(current_user.id, scope, filters, (rides[limit - 1].id,))
            if len(rides) > limit
            else None
        ),
    )
