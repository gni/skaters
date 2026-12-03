import asyncio
from datetime import UTC, datetime

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import ValidationError

import app.modules.auth.public as security
import app.modules.location.contracts as location_contracts
from app.config import settings
from app.modules.location.support import (
    MAX_SOCKET_MESSAGES_PER_SECOND,
    SESSION_CHECK_SECONDS,
    get_authorized_viewers_async,
    logger,
    session_is_active,
)
from app.modules.location.websocket_manager import manager


async def serve_location_socket(ws: WebSocket):
    if ws.headers.get("origin") not in settings.cors_origins:
        await ws.close(code=1008)
        return
    token = ws.cookies.get(settings.session_cookie_name)
    identity = security.read_token(token, purpose="session") if token else None
    protocols = ws.scope.get("subprotocols", ())
    if (
        identity is None
        or len(protocols) != 2
        or protocols[0] != "skaters.location.v1"
        or len(protocols[1]) != len("skaters.session.") + 64
        or not protocols[1].isascii()
        or not protocols[1].startswith("skaters.session.")
        or not security.matches_session_binding(
            protocols[1][len("skaters.session.") :], identity.session_id
        )
    ):
        await ws.close(code=1008)
        return
    if identity is None or not await session_is_active(identity):
        await ws.close(code=4001)
        return

    user_id = identity.user_id
    try:
        if not await manager.connect(user_id, ws, identity.session_id):
            await ws.close(code=1008)
            return
        # The account may have been deleted while the socket was being accepted.
        if not await session_is_active(identity):
            await ws.close(code=4001)
            return
        loop = asyncio.get_running_loop()
        message_window_end = loop.time() + 1
        message_count = 0
        next_check = loop.time() + SESSION_CHECK_SECONDS
        while True:
            if loop.time() >= next_check:
                if not await session_is_active(identity):
                    await ws.close(code=4001)
                    return
                if not await manager.reconcile_connection(user_id, ws, identity.session_id):
                    await ws.close(code=1011)
                    return
                next_check = loop.time() + SESSION_CHECK_SECONDS
            try:
                message = await asyncio.wait_for(
                    ws.receive(), timeout=max(0, next_check - loop.time())
                )
            except TimeoutError:
                continue
            if message["type"] == "websocket.disconnect":
                return
            now = loop.time()
            if now >= message_window_end:
                message_window_end = now + 1
                message_count = 0
            message_count += 1
            if message_count > MAX_SOCKET_MESSAGES_PER_SECOND:
                await ws.close(code=1008)
                return
            data = message.get("text")
            if not isinstance(data, str):
                await ws.close(code=1003)
                return
            if len(data.encode("utf-8")) > 1024:
                await ws.close(code=1009)
                return
            if manager.is_throttled(user_id):
                continue
            try:
                point = location_contracts.LiveLocationReceive.model_validate_json(data)
            except ValidationError:
                continue
            update_timestamp = datetime.now(UTC)
            authorization_generation = manager.authorization_generation(user_id)
            if authorization_generation is None:
                return
            viewers = set() if manager.distributed else await get_authorized_viewers_async(identity)
            if viewers is None:
                await ws.close(code=4001)
                return
            await manager.broadcast_location(
                location_contracts.LiveLocationBroadcast(
                    user_id=user_id,
                    latitude=round(point.latitude, 3),
                    longitude=round(point.longitude, 3),
                    timestamp=update_timestamp,
                ),
                viewers,
                authorization_generation=authorization_generation,
                sharer_session_id=identity.session_id,
            )
    except WebSocketDisconnect:
        return
    except Exception as exc:  # noqa: BLE001 - close the socket safely on unexpected failures
        logger.error("Live location socket failed (%s)", type(exc).__name__)
        if ws.application_state.name == "CONNECTED":
            await ws.close(code=1011)
    finally:
        manager.disconnect(user_id, ws)
