from fastapi import APIRouter, WebSocket

from app.modules.location.features.live_socket.handler import serve_location_socket
from app.shared.http.json_routes import JSONBodyRoute

router = APIRouter(route_class=JSONBodyRoute)


@router.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await serve_location_socket(ws)
