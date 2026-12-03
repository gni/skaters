from fastapi import HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.skateparks.contracts import Skatepark
from app.modules.skateparks.repo import AsyncSkateparkRepository
from app.shared.http.client_ip import request_rate_limit_key
from app.shared.security.rate_limit import auth_attempt_budget

_LOOKUP_ATTEMPTS = auth_attempt_budget('skateparks:lookup-ip', attempts=60, seconds=60)


async def get_park(request: Request, response: Response, session: AsyncSession, park_id: int) -> Skatepark:
    await run_in_threadpool(_LOOKUP_ATTEMPTS.check, request_rate_limit_key(request))
    if park_id > 2**31 - 1:
        raise HTTPException(status_code=404, detail='Skatepark not found', headers={'Cache-Control': 'no-store'})
    park = await AsyncSkateparkRepository(session).get_verified_by_id(park_id)
    if park is None:
        raise HTTPException(status_code=404, detail='Skatepark not found', headers={'Cache-Control': 'no-store'})
    result = Skatepark.model_validate(park)
    response.headers['Cache-Control'] = 'public, max-age=60'
    return result
