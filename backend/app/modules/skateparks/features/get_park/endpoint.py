from typing import Annotated

from fastapi import APIRouter, Path, Request, Response

from app.modules.skateparks.contracts import Skatepark
from app.modules.skateparks.features.get_park import handler
from app.shared.db.async_dependencies import AsyncRequestSession

router = APIRouter()


@router.get('/{park_id}', response_model=Skatepark)
async def get_park(
    request: Request,
    response: Response,
    session: AsyncRequestSession,
    park_id: Annotated[str, Path(pattern=r'^[1-9][0-9]{0,9}$')],
) -> Skatepark:
    return await handler.get_park(request, response, session, int(park_id))
