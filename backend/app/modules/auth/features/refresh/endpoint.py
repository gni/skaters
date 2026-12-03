from fastapi import (
    APIRouter,
    Request,
    Response,
    status,
)

from app.modules.auth.features.refresh import handler as _handler
from app.shared.db.async_dependencies import AsyncRequestSession
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post("/refresh", status_code=status.HTTP_204_NO_CONTENT)
async def refresh_session(response: Response, request: Request, session: AsyncRequestSession):
    return await _handler.refresh_session(response, request, session)
