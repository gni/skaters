from fastapi import APIRouter

from app.modules.skateparks.features.list_countries import handler as _handler
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.get("/countries", response_model=list[str])
def get_park_countries():
    return _handler.get_park_countries()
