"""Transient Redis Pub/Sub transport for the existing location connection manager.

No replay, persistent coordinate keys, or local fallback in distributed mode.
The receiver must independently authorize every location event.
"""

import asyncio
import logging
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from app.modules.location.fanout_events import FanoutEvent, LocationEvent, MAX_EVENT_BYTES, decode_event

logger = logging.getLogger(__name__)
CHANNEL = 'skaters:location:events:v1'
MAX_SEEN_EVENTS = 4096
SEEN_SECONDS = 30


class LocationFanout:
    def __init__(self, client: Any, receive: Callable[[FanoutEvent], Awaitable[None]], invalidate: Callable[[], Awaitable[None]], *, subscribe: bool):
        self.client = client
        self.receive = receive
        self.invalidate = invalidate
        self.subscribe = subscribe
        self.ready = False
        self._closed = False
        self._continuity = 0
        self._task: asyncio.Task | None = None
        self._seen: OrderedDict[str, float] = OrderedDict()

    def start(self) -> None:
        if self.subscribe and self._task is None and not self._closed:
            self._task = asyncio.create_task(self._run())

    async def publish(self, event: FanoutEvent) -> bool:
        if self._closed or (isinstance(event, LocationEvent) and not self.ready):
            return False
        payload = event.model_dump_json().encode('utf-8')
        if len(payload) > MAX_EVENT_BYTES:
            return False
        try:
            await self.client.publish(CHANNEL, payload)
            return True
        except Exception:
            logger.warning('Location event publication unavailable')
            if self.subscribe:
                self.ready = False
                self._continuity += 1
                await self.invalidate()
            return False

    def _remember(self, event_id: str) -> bool:
        now = asyncio.get_running_loop().time()
        while self._seen and next(iter(self._seen.values())) <= now - SEEN_SECONDS:
            self._seen.popitem(last=False)
        if event_id in self._seen:
            return False
        if len(self._seen) >= MAX_SEEN_EVENTS:
            raise RuntimeError('Location event capacity exceeded')
        self._seen[event_id] = now
        return True

    async def _run(self) -> None:
        delay = 1.0
        while not self._closed:
            self.ready = False
            try:
                async with self.client.pubsub() as subscription:
                    await subscription.subscribe(CHANNEL)
                    continuity = self._continuity
                    acknowledged = False
                    loop = asyncio.get_running_loop()
                    deadline = loop.time() + 5
                    ping_deadline: float | None = None
                    next_ping = loop.time() + 5
                    while not self._closed:
                        message = await subscription.get_message(ignore_subscribe_messages=False, timeout=1.0)
                        now = loop.time()
                        if continuity != self._continuity:
                            raise RuntimeError('Location transport continuity lost')
                        if not acknowledged and now >= deadline:
                            raise RuntimeError('Location subscription unavailable')
                        if ping_deadline is not None and now >= ping_deadline:
                            raise RuntimeError('Location subscription heartbeat lost')
                        if acknowledged and ping_deadline is None and now >= next_ping:
                            await subscription.ping('location-heartbeat')
                            ping_deadline = now + 5
                        if message is None:
                            continue
                        kind = message.get('type')
                        if kind == 'subscribe':
                            if acknowledged:
                                raise RuntimeError('Location subscription continuity lost')
                            if message.get('channel') not in (CHANNEL, CHANNEL.encode()):
                                raise RuntimeError('Unexpected location subscription')
                            acknowledged = True
                            self._seen.clear()
                            self.ready = True
                            delay = 1.0
                            continue
                        if kind == 'pong':
                            if message.get('data') not in ('location-heartbeat', b'location-heartbeat') or ping_deadline is None:
                                raise RuntimeError('Unexpected location subscription heartbeat')
                            ping_deadline = None
                            next_ping = loop.time() + 5
                            continue
                        if not acknowledged or not self.ready or kind != 'message' or message.get('channel') not in (CHANNEL, CHANNEL.encode()):
                            raise RuntimeError('Invalid location subscription state')
                        event = decode_event(message.get('data'), datetime.now(UTC))
                        if event is None:
                            raise RuntimeError('Invalid or expired location event')
                        if self._remember(event.event_id):
                            async with asyncio.timeout(5):
                                await self.receive(event)
            except asyncio.CancelledError:
                raise
            except Exception:
                self.ready = False
                await self.invalidate()
                logger.warning('Location subscription unavailable; connections invalidated')
                await asyncio.sleep(delay)
                delay = min(delay * 2, 15.0)
            finally:
                self.ready = False
                self._seen.clear()

    async def close(self) -> None:
        self._closed = True
        self.ready = False
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        try:
            await self.invalidate()
        finally:
            await self.client.aclose()
