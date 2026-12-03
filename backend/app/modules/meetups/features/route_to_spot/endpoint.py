from typing import Literal

from fastapi import APIRouter, Request, Response

import app.shared.contracts as shared_contracts
from app.shared.db.async_dependencies import AsyncRequestSession
from app.integrations.routing import ParkRoute
from app.modules.meetups.features.route_to_spot.handler import route_to_pin
from app.modules.meetups.support import CurrentUser, MeetupRouteRequest
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.post("/{friend_id}/route", response_model=ParkRoute)
async def route_to_meetup_spot(
    friend_id: shared_contracts.DatabaseID,
    payload: MeetupRouteRequest,
    request: Request,
    current_user: CurrentUser,
    session: AsyncRequestSession,
    response: Response,
    pin: Literal["own", "friend"] = "friend",
):
    route = await route_to_pin(friend_id, payload, request.state.authenticated_session_id, current_user, session, pin)
    response.headers["Cache-Control"] = "no-store"
    return route
