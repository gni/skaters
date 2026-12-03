"""Regression coverage for process-local location delivery authorization."""

import asyncio
import json
import unittest
from datetime import UTC, datetime
from unittest.mock import Mock

from fastapi import WebSocket


class LocationDeliveryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from app.modules.location.websocket_manager import ConnectionManager

        self.manager = ConnectionManager()
        self.sharer = Mock(spec=WebSocket)
        self.viewer = Mock(spec=WebSocket)
        self.sharer.scope = {'subprotocols': []}
        self.viewer.scope = {'subprotocols': []}
        self.assertTrue(await self.manager.connect(1, self.sharer, 'sharer-session'))
        self.assertTrue(await self.manager.connect(2, self.viewer, 'viewer-session'))
        self.viewers = {(2, 'viewer-session')}

    def make_update(self):
        from app.modules.location.contracts import LiveLocationBroadcast

        return LiveLocationBroadcast(
            user_id=1,
            latitude=0.0,
            longitude=0.0,
            timestamp=datetime.now(UTC),
        )

    async def test_revocation_invalidates_old_authorization(self):
        generation = self.manager.authorization_generation(1)
        removed = asyncio.Event()

        async def receive(payload):
            if json.loads(payload).get('type') == 'location_removed':
                removed.set()

        self.viewer.send_text.side_effect = receive
        self.manager.notify_location_removed(2, 1)
        await self.manager.broadcast_location(
            self.make_update(), self.viewers,
            authorization_generation=generation,
        )
        await asyncio.wait_for(removed.wait(), timeout=1)
        self.viewer.send_text.assert_awaited_once()
        self.assertIsNot(generation, self.manager.authorization_generation(1))

    async def test_queued_send_rechecks_authorization(self):
        generation = self.manager.authorization_generation(1)
        lock = self.manager._send_locks.setdefault(self.viewer, asyncio.Lock())
        removed = asyncio.Event()

        async def receive(payload):
            if json.loads(payload).get('type') == 'location_removed':
                removed.set()

        self.viewer.send_text.side_effect = receive
        async with lock:
            pending = asyncio.create_task(self.manager._send_location(
                2, self.viewer, self.make_update().model_dump_json(),
                authorization=(1, generation),
            ))
            await asyncio.sleep(0)
            self.manager.notify_location_removed(2, 1)

        await pending
        await asyncio.wait_for(removed.wait(), timeout=1)
        self.viewer.send_text.assert_awaited_once()

    async def test_reconnect_does_not_reuse_authorization(self):
        generation = self.manager.authorization_generation(1)
        self.manager.disconnect(1, self.sharer)
        self.assertTrue(await self.manager.connect(1, self.sharer, 'new-session'))
        self.assertIsNot(generation, self.manager.authorization_generation(1))
        await self.manager.broadcast_location(
            self.make_update(), self.viewers,
            authorization_generation=generation,
        )
        self.viewer.send_text.assert_not_awaited()

    async def test_deleted_account_disconnects_and_invalidates_pending_delivery(self):
        generation = self.manager.authorization_generation(1)
        await self.manager.disconnect_account(1)
        self.sharer.close.assert_awaited_once_with(code=4001)
        self.assertNotIn(1, self.manager.active_connections)
        self.assertIsNone(self.manager.authorization_generation(1))
        await self.manager.broadcast_location(
            self.make_update(), self.viewers,
            authorization_generation=generation,
        )
        self.viewer.send_text.assert_not_awaited()
        self.assertIn(2, self.manager.active_connections)

    async def test_fresh_authorization_can_deliver(self):
        await self.manager.broadcast_location(
            self.make_update(), self.viewers,
            authorization_generation=self.manager.authorization_generation(1),
        )
        self.viewer.send_text.assert_awaited_once()

    async def test_wrong_recipient_session_cannot_receive(self):
        await self.manager.broadcast_location(
            self.make_update(), {(2, 'wrong-session')},
            authorization_generation=self.manager.authorization_generation(1),
        )
        self.viewer.send_text.assert_not_awaited()

    async def asyncTearDown(self):
        self.manager.disconnect(1, self.sharer)
        self.manager.disconnect(2, self.viewer)
