"""Deterministic cross-worker delivery fixtures; no deployment Redis required."""

import asyncio
import json
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

from fastapi import WebSocket

from app.modules.location.contracts import LiveLocationBroadcast
from app.modules.location.fanout import CHANNEL, LocationFanout
from app.modules.location.fanout_events import LocationEvent, Recipient, RemovalEvent, decode_event
from app.modules.location.websocket_manager import ConnectionManager

SHARER_SESSION = 'a' * 64
VIEWER_SESSION = 'b' * 64
OTHER_SESSION = 'c' * 64
REVISION = '1' * 32


def socket():
    ws = Mock(spec=WebSocket)
    ws.scope = {'subprotocols': []}
    return ws


class Subscription:
    def __init__(self, broker):
        self.broker = broker
        self.messages = asyncio.Queue(maxsize=64)

    async def __aenter__(self):
        self.broker.subscribers.add(self)
        return self

    async def __aexit__(self, *_):
        self.broker.subscribers.discard(self)

    async def subscribe(self, channel):
        self.messages.put_nowait({'type': 'subscribe', 'channel': channel.encode(), 'data': 1})

    async def get_message(self, **_):
        message = await self.messages.get()
        if isinstance(message, Exception):
            raise message
        return message

    async def ping(self, payload):
        self.messages.put_nowait({'type': 'pong', 'data': payload.encode()})


class Broker:
    def __init__(self):
        self.subscribers = set()
        self.failed = False
        self.events = []

    def pubsub(self):
        return Subscription(self)

    async def publish(self, channel, payload):
        if self.failed:
            raise OSError('synthetic broker outage')
        self.events.append(payload)
        for subscription in tuple(self.subscribers):
            subscription.messages.put_nowait({'type': 'message', 'channel': channel.encode(), 'data': payload})
        return len(self.subscribers)

    async def aclose(self):
        pass


class FanoutTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.broker = Broker()
        self.first = ConnectionManager()
        self.second = ConnectionManager()
        self.authorized = {(2, VIEWER_SESSION): REVISION}
        self.read = AsyncMock(side_effect=self.read_revisions)
        self.transports = []
        for manager in (self.first, self.second):
            transport = LocationFanout(self.broker, manager.receive_fanout_event, manager.invalidate_connections, subscribe=True)
            manager.attach_fanout(transport, self.read)
            transport.start()
            self.transports.append(transport)
        await self.until(lambda: all(item.ready for item in self.transports))
        self.sharer = socket()
        self.viewer = socket()
        self.other = socket()
        self.assertTrue(await self.first.connect(1, self.sharer, SHARER_SESSION))
        self.assertTrue(await self.second.connect(2, self.viewer, VIEWER_SESSION))
        self.assertTrue(await self.second.connect(2, self.other, OTHER_SESSION))

    async def asyncTearDown(self):
        for transport in self.transports:
            await transport.close()

    async def read_revisions(self, sharer, session, candidates):
        if sharer != 1 or session != SHARER_SESSION:
            return None
        return {key: value for key, value in self.authorized.items() if candidates is None or key in candidates}

    async def until(self, condition):
        async with asyncio.timeout(3):
            while not condition():
                await asyncio.sleep(.005)

    async def broadcast(self):
        await self.first.broadcast_location(LiveLocationBroadcast(user_id=1, latitude=48.8, longitude=2.3, timestamp=datetime.now(UTC)), set(), authorization_generation=self.first.authorization_generation(1), sharer_session_id=SHARER_SESSION)

    async def test_cross_worker_delivery_and_duplicate_suppression(self):
        await self.broadcast()
        await self.until(lambda: self.viewer.send_text.await_count == 1)
        self.other.send_text.assert_not_awaited()
        self.sharer.send_text.assert_not_awaited()
        event = self.broker.events[-1]
        await self.broker.publish(CHANNEL, event)
        await self.until(lambda: all(s.messages.empty() for s in self.broker.subscribers))
        self.viewer.send_text.assert_awaited_once()
        payload = json.loads(self.viewer.send_text.call_args.args[0])
        self.assertEqual(set(payload), {'user_id', 'latitude', 'longitude', 'timestamp'})

    async def test_revision_change_rejects_delayed_event(self):
        event = LocationEvent(event_id=uuid4().hex, sharer_id=1, sharer_session_id=SHARER_SESSION, timestamp=datetime.now(UTC), latitude=1.0, longitude=2.0, recipients=(Recipient(user_id=2, session_id=VIEWER_SESSION, revision=REVISION),))
        self.authorized[(2, VIEWER_SESSION)] = '2' * 32
        await self.second.receive_fanout_event(event)
        self.viewer.send_text.assert_not_awaited()

    async def test_committed_revocation_clears_remote_marker(self):
        await self.broadcast()
        await self.until(lambda: self.viewer.send_text.await_count == 1)
        self.authorized.clear()
        await self.first.notify_location_removed_async(2, 1)
        await self.until(lambda: self.viewer.send_text.await_count == 2)
        self.assertEqual(json.loads(self.viewer.send_text.call_args.args[0])['type'], 'location_removed')
        await self.broadcast()
        self.assertEqual(self.viewer.send_text.await_count, 2)

    async def test_missed_revocation_reconciles_current_authorization(self):
        await self.broadcast()
        await self.until(lambda: self.viewer.send_text.await_count == 1)
        self.authorized.clear()
        self.assertFalse(await self.second.reconcile_connection(2, self.viewer, VIEWER_SESSION))

    async def test_private_publisher_disconnects_remote_account(self):
        private = ConnectionManager()
        transport = LocationFanout(self.broker, private.receive_fanout_event, private.invalidate_connections, subscribe=False)
        private.attach_fanout(transport, self.read)
        try:
            await private.disconnect_account(2)
            await self.until(lambda: self.viewer.close.await_count == 1 and self.other.close.await_count == 1)
            self.viewer.close.assert_awaited_once_with(code=4001)
            self.assertNotIn(2, self.second.active_connections)
        finally:
            await transport.close()

    async def test_broker_publication_failure_has_no_local_fallback(self):
        self.broker.failed = True
        await self.broadcast()
        self.assertFalse(self.transports[0].ready)
        self.sharer.close.assert_awaited_once_with(code=1011)
        self.viewer.send_text.assert_not_awaited()
        self.assertFalse(await self.first.connect(3, socket(), 'd' * 64))

    async def test_subscription_loss_invalidates_existing_connections(self):
        for subscription in tuple(self.broker.subscribers):
            subscription.messages.put_nowait(OSError('synthetic disconnect'))
        await self.until(lambda: not any(item.ready for item in self.transports))
        await self.until(lambda: self.viewer.close.await_count == 1)
        self.viewer.close.assert_awaited_once_with(code=1011)
        self.assertFalse(self.second.active_connections)


class EventValidationTests(unittest.TestCase):
    def test_strict_envelope_and_freshness(self):
        event = RemovalEvent(event_id=uuid4().hex, sharer_id=1, viewer_id=2, timestamp=datetime.now(UTC))
        self.assertEqual(decode_event(event.model_dump_json().encode()), event)
        self.assertIsNone(decode_event(event.model_dump_json().encode(), event.timestamp + timedelta(seconds=16)))
        self.assertIsNone(decode_event(b'x' * 65537))
        self.assertIsNone(decode_event(b'{}'))
        payload = event.model_dump(mode='json')
        payload['viewer_id'] = '2'
        self.assertIsNone(decode_event(json.dumps(payload).encode()))
        payload['viewer_id'] = 2
        payload['unknown'] = 'synthetic'
        self.assertIsNone(decode_event(json.dumps(payload).encode()))
