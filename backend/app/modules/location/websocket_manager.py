import asyncio
import json
import time
from datetime import UTC, datetime, timedelta
from collections.abc import Awaitable, Callable
from uuid import uuid4

from fastapi import WebSocket, WebSocketDisconnect

from app.modules.location.contracts import LiveLocationBroadcast
from app.modules.location.fanout import LocationFanout
from app.modules.location.fanout_events import (
    DisconnectEvent, FanoutEvent, LocationEvent, RemovalEvent, Recipient,
    MAX_EVENT_AGE, MAX_RECIPIENTS,
)

RevisionReader = Callable[[int, str, set[tuple[int, str]] | None], Awaitable[dict[tuple[int, str], str] | None]]
MAX_TRACKED_SHARERS = 256
MARKER_LIFETIME = timedelta(seconds=30)


class ConnectionManager:
    def __init__(self, throttle_delay: int = 5, *, max_connections_per_user: int = 3):
        self.active_connections: dict[int, dict[WebSocket, str | None]] = {}
        self.last_message_time: dict[int, float] = {}
        self._send_locks: dict[WebSocket, asyncio.Lock] = {}
        self._authorization_generations: dict[int, object] = {}
        self.throttle_delay = throttle_delay
        self.max_connections_per_user = max_connections_per_user
        self._loop: asyncio.AbstractEventLoop | None = None
        self._fanout: LocationFanout | None = None
        self._read_revisions: RevisionReader | None = None
        self._delivered: dict[WebSocket, dict[int, tuple[str, str, datetime]]] = {}

    def attach_fanout(self, fanout: LocationFanout, read_revisions: RevisionReader) -> None:
        if self._fanout is not None or self.active_connections:
            raise RuntimeError('Location transport already initialized')
        self._fanout = fanout
        self._read_revisions = read_revisions

    def detach_fanout(self, fanout: LocationFanout) -> None:
        if self._fanout is fanout:
            self._fanout = None
            self._read_revisions = None

    @property
    def distributed(self) -> bool:
        return self._fanout is not None

    async def invalidate_connections(self) -> None:
        connections = [ws for sockets in self.active_connections.values() for ws in sockets]
        self.active_connections.clear()
        self._authorization_generations.clear()
        self.last_message_time.clear()
        self._send_locks.clear()
        self._delivered.clear()
        for start in range(0, len(connections), 32):
            await asyncio.gather(*(self._close_socket(ws, 1011) for ws in connections[start:start + 32]))

    @staticmethod
    async def _close_socket(ws: WebSocket, code: int) -> None:
        try:
            await asyncio.wait_for(ws.close(code=code), timeout=2)
        except (WebSocketDisconnect, OSError, RuntimeError, TimeoutError):
            pass

    async def connect(self, user_id: int, ws: WebSocket, session_id: str) -> bool:
        self._loop = asyncio.get_running_loop()
        if self._fanout is not None and not self._fanout.ready:
            return False
        connections = self.active_connections.get(user_id)
        if (
            connections is not None
            and len(connections) >= self.max_connections_per_user
        ):
            return False
        connections = self.active_connections.setdefault(user_id, {})
        connections[ws] = None
        await ws.accept(
            subprotocol="skaters.location.v1"
            if "skaters.location.v1" in ws.scope.get("subprotocols", ())
            else None
        )
        if self.active_connections.get(user_id) is not connections or ws not in connections or (self._fanout is not None and not self._fanout.ready):
            return False
        connections[ws] = session_id
        self._authorization_generations.setdefault(user_id, object())
        return True

    def disconnect(self, user_id: int, ws: WebSocket) -> None:
        self._send_locks.pop(ws, None)
        self._delivered.pop(ws, None)
        connections = self.active_connections.get(user_id)
        if connections is None:
            return
        connections.pop(ws, None)
        if not connections:
            self.active_connections.pop(user_id)
            self.last_message_time.pop(user_id, None)
            self._authorization_generations.pop(user_id, None)

    async def disconnect_account(self, user_id: int) -> None:
        """Propagate a committed account revocation to every worker."""
        await self._disconnect_account_local(user_id)
        if self._fanout is not None:
            await self._fanout.publish(DisconnectEvent(event_id=uuid4().hex, user_id=user_id, timestamp=datetime.now(UTC)))

    async def _disconnect_account_local(self, user_id: int) -> None:
        """Invalidate pending broadcasts before closing the deleted account's sockets."""
        self._authorization_generations.pop(user_id, None)
        self.last_message_time.pop(user_id, None)
        connections = self.active_connections.pop(user_id, {})
        for ws in connections:
            self._send_locks.pop(ws, None)
            self._delivered.pop(ws, None)

        async def close_socket(ws: WebSocket) -> None:
            try:
                await asyncio.wait_for(ws.close(code=4001), timeout=2)
            except (WebSocketDisconnect, OSError, RuntimeError, TimeoutError):
                pass

        await asyncio.gather(*(close_socket(ws) for ws in connections))

    def is_throttled(self, user_id: int) -> bool:
        current_time = time.monotonic()
        last_time = self.last_message_time.get(user_id, float("-inf"))

        if current_time - last_time < self.throttle_delay:
            return True

        self.last_message_time[user_id] = current_time
        return False

    def authorization_generation(self, sharer_id: int) -> object | None:
        return self._authorization_generations.get(sharer_id)

    async def broadcast_location(
        self,
        update: LiveLocationBroadcast,
        viewers: set[tuple[int, str]],
        *,
        authorization_generation: object,
        sharer_session_id: str | None = None,
    ) -> None:
        if self._authorization_generations.get(update.user_id) is not authorization_generation:
            return
        if self._fanout is not None:
            if not sharer_session_id or self._read_revisions is None or not self._fanout.ready:
                return
            revisions = await self._read_revisions(update.user_id, sharer_session_id, None)
            if revisions is None:
                await self._disconnect_account_local(update.user_id)
                return
            if not revisions or len(revisions) > MAX_RECIPIENTS or self._authorization_generations.get(update.user_id) is not authorization_generation:
                return
            if sharer_session_id not in self.active_connections.get(update.user_id, {}).values():
                return
            event = LocationEvent(
                event_id=uuid4().hex, sharer_id=update.user_id, sharer_session_id=sharer_session_id,
                timestamp=update.timestamp, latitude=update.latitude, longitude=update.longitude,
                recipients=tuple(Recipient(user_id=viewer, session_id=session, revision=revision)
                                 for (viewer, session), revision in revisions.items()),
            )
            if datetime.now(UTC) - event.timestamp <= MAX_EVENT_AGE:
                await self._fanout.publish(event)
            return
        payload = update.model_dump_json()
        recipients = [
            (viewer_id, ws)
            for viewer_id in {user_id for user_id, _ in viewers}
            for ws, session_id in self.active_connections.get(viewer_id, {}).items()
            if session_id is not None and (viewer_id, session_id) in viewers
        ]
        await asyncio.gather(
            *(
                self._send_location(
                    viewer_id, ws, payload,
                    authorization=(update.user_id, authorization_generation),
                )
                for viewer_id, ws in recipients
            )
        )

    async def notify_location_removed_async(self, viewer_id: int, sharer_id: int) -> None:
        if sharer_id in self._authorization_generations:
            self._authorization_generations[sharer_id] = object()
        removed_at = datetime.now(UTC)
        if self._fanout is None:
            await self.broadcast_location_removed(viewer_id, sharer_id, removed_at=removed_at)
        else:
            await self._fanout.publish(RemovalEvent(event_id=uuid4().hex, viewer_id=viewer_id, sharer_id=sharer_id, timestamp=removed_at))

    def notify_location_removed(self, viewer_id: int, sharer_id: int) -> None:
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        removed_at = datetime.now(UTC)

        def schedule_removal() -> None:
            if sharer_id in self._authorization_generations:
                self._authorization_generations[sharer_id] = object()
            loop.create_task(
                self.broadcast_location_removed(
                    viewer_id, sharer_id, removed_at=removed_at
                )
            )

        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None

        try:
            if running_loop is loop:
                schedule_removal()
            else:
                loop.call_soon_threadsafe(schedule_removal)
        except RuntimeError:
            return

    async def broadcast_location_removed(
        self, viewer_id: int, sharer_id: int, *, removed_at: datetime | None = None
    ) -> None:
        payload = json.dumps(
            {
                "type": "location_removed",
                "user_id": sharer_id,
                "timestamp": (removed_at or datetime.now(UTC)).isoformat(),
            },
            separators=(",", ":"),
        )
        recipients = [
            (viewer_id, ws)
            for ws, session_id in self.active_connections.get(viewer_id, {}).items()
            if session_id is not None
        ]
        await asyncio.gather(
            *(
                self._send_location(recipient_id, ws, payload)
                for recipient_id, ws in recipients
            )
        )

    async def receive_fanout_event(self, event: FanoutEvent) -> None:
        if self._fanout is None or not self._fanout.ready:
            return
        if isinstance(event, DisconnectEvent):
            await self._disconnect_account_local(event.user_id)
            return
        if isinstance(event, RemovalEvent):
            if event.sharer_id in self._authorization_generations:
                self._authorization_generations[event.sharer_id] = object()
            for ws in tuple(self.active_connections.get(event.viewer_id, {})):
                await self._remove_delivered(event.viewer_id, ws, event.sharer_id, event.timestamp)
            return
        payload = LiveLocationBroadcast(user_id=event.sharer_id, latitude=event.latitude, longitude=event.longitude, timestamp=event.timestamp).model_dump_json()
        for recipient in event.recipients:
            for ws, session_id in tuple(self.active_connections.get(recipient.user_id, {}).items()):
                if session_id != recipient.session_id:
                    continue
                if datetime.now(UTC) - event.timestamp > MAX_EVENT_AGE:
                    return
                await self._deliver_fanout_location(ws, recipient, event, payload)

    async def _deliver_fanout_location(self, ws: WebSocket, recipient: Recipient, event: LocationEvent, payload: str) -> None:
        lock = self._send_locks.setdefault(ws, asyncio.Lock())
        async with lock:
            if self._read_revisions is None or self._fanout is None or not self._fanout.ready:
                return
            key = (recipient.user_id, recipient.session_id)
            if self.active_connections.get(recipient.user_id, {}).get(ws) != recipient.session_id:
                return
            tracked = self._delivered.setdefault(ws, {})
            previous = tracked.get(event.sharer_id)
            if previous is not None and event.timestamp <= previous[2]:
                return
            # Recheck after acquiring the socket's send lock, including the
            # exact authorization revision captured before publication.
            revisions = await self._read_revisions(event.sharer_id, event.sharer_session_id, {key})
            if revisions is None or revisions.get(key) != recipient.revision:
                if previous is not None:
                    self.disconnect(recipient.user_id, ws)
                    await self._close_socket(ws, 1011)
                return
            if not self._fanout.ready or self.active_connections.get(recipient.user_id, {}).get(ws) != recipient.session_id or datetime.now(UTC) - event.timestamp > MAX_EVENT_AGE:
                return
            if event.sharer_id not in tracked and len(tracked) >= MAX_TRACKED_SHARERS:
                self.disconnect(recipient.user_id, ws)
                await self._close_socket(ws, 1011)
                return
            try:
                async with asyncio.timeout(2):
                    await ws.send_text(payload)
                if self.active_connections.get(recipient.user_id, {}).get(ws) == recipient.session_id:
                    tracked[event.sharer_id] = (event.sharer_session_id, recipient.revision, event.timestamp)
            except (WebSocketDisconnect, OSError, RuntimeError, TimeoutError):
                self.disconnect(recipient.user_id, ws)
                await self._close_socket(ws, 1011)

    async def _remove_delivered(self, viewer_id: int, ws: WebSocket, sharer_id: int, removed_at: datetime) -> None:
        lock = self._send_locks.setdefault(ws, asyncio.Lock())
        async with lock:
            if self.active_connections.get(viewer_id, {}).get(ws) is None:
                return
            previous = self._delivered.get(ws, {}).pop(sharer_id, None)
            cutoff = max(removed_at, previous[2]) if previous else removed_at
            payload = json.dumps({'type': 'location_removed', 'user_id': sharer_id, 'timestamp': cutoff.isoformat()}, separators=(',', ':'))
            try:
                async with asyncio.timeout(2):
                    await ws.send_text(payload)
            except (WebSocketDisconnect, OSError, RuntimeError, TimeoutError):
                self.disconnect(viewer_id, ws)
                await self._close_socket(ws, 1011)

    async def reconcile_connection(self, viewer_id: int, ws: WebSocket, session_id: str) -> bool:
        """Check previously delivered marker authorization even if a control event was lost."""
        if self._fanout is None:
            return True
        if not self._fanout.ready or self._read_revisions is None:
            return False
        key = (viewer_id, session_id)
        for sharer_id, (sharer_session, revision, timestamp) in tuple(self._delivered.get(ws, {}).items()):
            if self.active_connections.get(viewer_id, {}).get(ws) != session_id or not self._fanout.ready:
                return False
            if datetime.now(UTC) - timestamp > MARKER_LIFETIME:
                current = self._delivered.get(ws, {})
                if current.get(sharer_id) == (sharer_session, revision, timestamp):
                    current.pop(sharer_id, None)
                continue
            async with asyncio.timeout(3):
                current = await self._read_revisions(sharer_id, sharer_session, {key})
            if current is None or current.get(key) != revision:
                # Close rather than risk a stale marker or remove a concurrently
                # authorized newer marker. The client clears its marker cache.
                return False
        return self._fanout.ready and self.active_connections.get(viewer_id, {}).get(ws) == session_id

    async def _send_location(
        self,
        viewer_id: int,
        ws: WebSocket,
        payload: str,
        *,
        authorization: tuple[int, object] | None = None,
    ) -> None:
        if self.active_connections.get(viewer_id, {}).get(ws) is None:
            return
        lock = self._send_locks.setdefault(ws, asyncio.Lock())
        async with lock:
            if self.active_connections.get(viewer_id, {}).get(ws) is None:
                return
            if authorization is not None:
                sharer_id, generation = authorization
                if self._authorization_generations.get(sharer_id) is not generation:
                    return
            try:
                async with asyncio.timeout(2):
                    await ws.send_text(payload)
            except (WebSocketDisconnect, OSError, RuntimeError, TimeoutError):
                connections = self.active_connections.get(viewer_id)
                if connections is not None and ws in connections:
                    connections[ws] = None
                try:
                    await asyncio.wait_for(ws.close(code=1011), timeout=2)
                except (WebSocketDisconnect, OSError, RuntimeError, TimeoutError):
                    return


manager = ConnectionManager()
