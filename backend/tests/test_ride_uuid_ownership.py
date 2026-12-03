"""Verify independent UUID-based ride persistence and account eligibility."""

import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine


class RideUUIDOwnershipTests(unittest.IsolatedAsyncioTestCase):
    async def test_ride_repository_uses_uuid_ownership_only(self):
        import app.models
        from app.modules.rides.repo import FreeRideRepository

        owner, other, unknown = uuid4(), uuid4(), uuid4()
        retry_key = str(uuid4())
        engine = create_async_engine('sqlite+aiosqlite:///:memory:', execution_options={
            'schema_translate_map': {'rides': None},
        })
        try:
            async with engine.begin() as connection:
                await connection.exec_driver_sql('''
                    CREATE TABLE free_rides (
                        id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL,
                        user_uuid CHAR(32) NOT NULL, title TEXT,
                        start_time DATETIME, end_time DATETIME,
                        duration_seconds INTEGER, distance_meters FLOAT,
                        average_speed_kmh FLOAT, path_data JSON,
                        client_ride_id TEXT
                    )
                ''')
                for ride_id, user_id, identity, key in (
                    (1, 10, owner, retry_key),
                    (2, 20, other, retry_key),
                    (3, 10, owner, None),
                ):
                    await connection.exec_driver_sql('''
                        INSERT INTO free_rides VALUES (
                            ?, ?, ?, 'Synthetic ride',
                            '2030-01-01 10:00:00', '2030-01-01 10:01:00',
                            60, 100, 6, '[[0,0,0],[0,0,60]]', ?
                        )
                    ''', (ride_id, user_id, identity.hex, key))
            async with AsyncSession(engine) as session:
                repository = FreeRideRepository(session)
                page = await repository.get_page(owner, 10, None)
                self.assertEqual([ride.id for ride in page], [3, 1])
                self.assertIn('path_data', inspect(page[0]).unloaded)
                next_page = await repository.get_page(owner, 10, 3)
                self.assertEqual([ride.id for ride in next_page], [1])
                self.assertEqual([ride.id for ride in await repository.get_page(other, 10, None)], [2])
                self.assertEqual(await repository.get_page(unknown, 10, None), [])
                self.assertTrue(await repository.has_reached_limit(owner, 2))
                self.assertFalse(await repository.has_reached_limit(owner, 3))
                self.assertFalse(await repository.has_reached_limit(other, 2))
                self.assertEqual((await repository.get_by_client_id(owner, retry_key)).id, 1)
                self.assertEqual((await repository.get_by_client_id(other, retry_key)).id, 2)
                self.assertIsNone(await repository.get_by_client_id(unknown, retry_key))
                self.assertIsNone(await repository.get_for_user(2, owner))
                self.assertIsNone(await repository.get_for_user(1, other))
                detail = await repository.get_for_user(1, owner)
                self.assertEqual(detail.id, 1)
                self.assertEqual(detail.user_id, 10)
                self.assertEqual(len(detail.path_data), 2)
        finally:
            await engine.dispose()

    async def test_ride_owner_must_match_active_account(self):
        from app.modules.auth.public import Principal
        from app.modules.rides.ownership import require_active_owner

        owner = uuid4()
        principal = Principal(id=1, stable_id=owner, is_youth=False, is_superuser=False, username=None)
        session = AsyncMock(spec=AsyncSession)
        with patch('app.modules.rides.ownership.get_active_account_uuid_async', new_callable=AsyncMock) as lookup:
            lookup.return_value = owner
            await require_active_owner(session, principal)
            lookup.assert_awaited_once_with(session, 1)
            for invalid in (None, uuid4()):
                lookup.return_value = invalid
                with self.assertRaises(HTTPException) as rejected:
                    await require_active_owner(session, principal)
                self.assertEqual(rejected.exception.status_code, 401)


    async def test_ride_mutation_revalidates_session_after_account_lock(self):
        from types import SimpleNamespace
        from app.modules.auth.public import Principal
        from app.modules.rides.ownership import lock_ride_owner

        owner = uuid4()
        principal = Principal(id=1, stable_id=owner, is_youth=False, is_superuser=False, username=None)
        request = SimpleNamespace(state=SimpleNamespace(authenticated_session_id=str(uuid4())))
        session = AsyncMock(spec=AsyncSession)
        events = []

        async def lock(*args):
            events.append('lock')

        async def active(*args):
            events.append('active')

        async def revoked(*args):
            events.append('session')
            return None

        with patch('app.modules.rides.ownership.lock_account_async', side_effect=lock), \
             patch('app.modules.rides.ownership.require_active_owner', side_effect=active), \
             patch('app.modules.rides.ownership.get_session_principal_async', side_effect=revoked):
            with self.assertRaises(HTTPException) as rejected:
                await lock_ride_owner(request, session, principal)
            self.assertEqual(rejected.exception.status_code, 401)
        self.assertEqual(events, ['lock', 'active', 'session'])
        session.rollback.assert_awaited_once()


class RideStatisticsTests(unittest.IsolatedAsyncioTestCase):
    async def test_average_speed_uses_fractional_duration(self):
        from datetime import UTC, datetime, timedelta

        import app.models
        from app.modules.rides.contracts import FreeRideCreate
        from app.modules.rides.repo import FreeRideRepository

        start = datetime(2025, 1, 1, tzinfo=UTC)
        start_ms = int(start.timestamp() * 1000)
        payload = FreeRideCreate(
            start_time=start,
            end_time=start + timedelta(seconds=1.5),
            path_data=[(0.0, 0.0, start_ms), (0.0, 0.00009, start_ms + 1500)],
        )
        session = AsyncMock(spec=AsyncSession)
        with patch('app.modules.rides.repo.haversine_distance_points', return_value=10.0):
            ride = await FreeRideRepository(session).create(payload, 1, uuid4())

        self.assertEqual(ride.duration_seconds, 1)
        self.assertAlmostEqual(ride.average_speed_kmh, 24.0)
        self.assertEqual(ride.distance_meters, 10.0)
        session.flush.assert_awaited_once()

    def test_duration_overflow_is_rejected(self):
        from datetime import UTC, datetime, timedelta

        from pydantic import ValidationError
        from app.modules.rides.contracts import FreeRideCreate

        start = datetime(2025, 1, 1, tzinfo=UTC)
        start_ms = int(start.timestamp() * 1000)
        points = [(0.0, 0.0, start_ms), (0.0, 0.0, start_ms + 1000)]

        with self.assertRaisesRegex(ValidationError, 'Ride duration exceeds the supported range'):
            FreeRideCreate(
                start_time=start,
                end_time=start + timedelta(seconds=2**31),
                path_data=points,
            )

        FreeRideCreate(
            start_time=start,
            end_time=start + timedelta(seconds=2**31 - 1),
            path_data=points,
        )
