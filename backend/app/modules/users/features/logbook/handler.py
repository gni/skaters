from datetime import UTC, datetime
from typing import Annotated

from fastapi import Depends, HTTPException, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.skateparks.public import get_logbook_async
from app.shared.http.pagination import (
    decode_page_cursor,
    encode_page_cursor,
    invalid_page_cursor,
)


def _require_single_logbook_parameters(request: Request) -> None:
    query = request.query_params
    if "before_visit" in query or "before_park" in query:
        raise HTTPException(
            status_code=422, detail="Reload the logbook to start again."
        )
    if any(len(query.getlist(key)) > 1 for key in ("limit", "before")):
        raise HTTPException(status_code=400, detail="Duplicate logbook query parameter")


async def get_user_logbook(
    response: Response,
    current_user: Principal,
    session: AsyncSession,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    before: Annotated[str | None, Query(min_length=1, max_length=386)] = None,
    _: None = Depends(_require_single_logbook_parameters),
):
    scope, filters = "users:logbook", (limit,)
    position = None
    if before is not None:
        fields = decode_page_cursor(before, current_user.id, scope, filters)
        if len(fields) != 2:
            raise invalid_page_cursor()
        timestamp, park_id = fields
        if (
            type(timestamp) is not str
            or type(park_id) is not int
            or not 0 < park_id <= 2**63 - 1
        ):
            raise invalid_page_cursor()
        try:
            visit = datetime.fromisoformat(timestamp)
            visit = (
                visit.replace(tzinfo=UTC)
                if visit.tzinfo is None
                else visit.astimezone(UTC)
            )
        except (ValueError, OverflowError):
            raise invalid_page_cursor() from None
        position = (visit, park_id)
    entries = await get_logbook_async(session, current_user.id, limit + 1, position)
    if len(entries) > limit:
        tail = entries[limit - 1]
        response.headers["X-Skaters-Next-Before"] = encode_page_cursor(
            current_user.id,
            scope,
            filters,
            (tail.last_visit.isoformat(), tail.park.id),
        )
    return entries[:limit]
