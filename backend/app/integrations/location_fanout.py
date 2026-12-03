"""Application-owned lifecycle for transient cross-worker location delivery."""

from contextlib import asynccontextmanager

from app.config import settings, shared_auth_limits_enabled
from app.integrations.location_authorization import get_authorized_viewer_revisions_async
from app.modules.auth.sessions import SessionIdentity
from app.modules.location.fanout import LocationFanout
from app.modules.location.websocket_manager import manager
from app.shared.redis_client import create_async_redis_client


async def read_revisions(sharer_id: int, session_id: str, candidates: set[tuple[int, str]] | None):
    return await get_authorized_viewer_revisions_async(SessionIdentity(sharer_id, session_id), candidates)


@asynccontextmanager
async def location_fanout_lifespan():
    # Use the existing shared-service configuration. Secure deployments cannot
    # silently downgrade to process-local location delivery.
    if not shared_auth_limits_enabled(cookie_secure=settings.cookie_secure):
        yield
        return
    public = settings.skaters_service_surface == 'public'
    if public and not settings.live_location_enabled:
        yield
        return
    client = create_async_redis_client(timeout=2, max_connections=16)
    fanout = LocationFanout(client, manager.receive_fanout_event, manager.invalidate_connections, subscribe=public)
    manager.attach_fanout(fanout, read_revisions)
    try:
        fanout.start()
        yield
    finally:
        try:
            await fanout.close()
        finally:
            manager.detach_fanout(fanout)
