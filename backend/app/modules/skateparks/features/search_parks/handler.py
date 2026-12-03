from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.skateparks.contracts import Skatepark
from app.modules.skateparks.repo import AsyncSkateparkRepository
from app.shared.contracts import clean_name
from app.shared.http.client_ip import request_rate_limit_key
from app.shared.search_text import normalize_search_text
from app.shared.security.rate_limit import auth_attempt_budget

_SEARCH_ATTEMPTS = auth_attempt_budget('skateparks:search-ip', attempts=60, seconds=60)


async def search_parks(request: Request, session: AsyncSession, query: str, limit: int) -> list[Skatepark]:
    await run_in_threadpool(_SEARCH_ATTEMPTS.check, request_rate_limit_key(request))
    try:
        cleaned = clean_name(query)
    except ValueError:
        raise HTTPException(status_code=422, detail='Invalid skatepark search') from None
    if len(normalize_search_text(cleaned)) < 2:
        raise HTTPException(status_code=422, detail='Enter at least two characters')
    parks = await AsyncSkateparkRepository(session).search_verified(cleaned, limit)
    return [Skatepark.model_validate(park) for park in parks]
