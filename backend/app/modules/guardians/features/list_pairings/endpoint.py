from fastapi import APIRouter

from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.guardians.contracts import Pairing
from app.modules.guardians.dependencies import CurrentUser
from app.modules.guardians.features.list_pairings.handler import load_pairings
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("", response_model=list[Pairing])
async def list_pairings(current_user: CurrentUser, session: AsyncRequestSession):
    return await load_pairings(current_user, session)
