"""UUID-only skatepark repository read regressions."""

import unittest
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine


class SkateparkUUIDOwnershipTests(unittest.IsolatedAsyncioTestCase):
    async def test_skatepark_repository_uuid_reads_are_independent(self):
        import app.models
        from app.modules.skateparks.models import CheckIn, LogbookVisit, Skatepark, SkateparkStatus
        from app.modules.skateparks.repo import AsyncSkateparkRepository, get_check_in_async

        owner, other, unknown = uuid4(), uuid4(), uuid4()
        first_visit, second_visit = uuid4(), uuid4()
        now = datetime(2030, 1, 1, tzinfo=UTC)
        engine = create_async_engine('sqlite+aiosqlite:///:memory:', execution_options={
            'schema_translate_map': {'skateparks': None, 'users': None},
        })
        try:
            async with engine.begin() as connection:
                for model in (Skatepark, CheckIn, LogbookVisit):
                    await connection.run_sync(model.__table__.create)
                for park_id, user_id, identity, status in (
                    (1, 10, owner, SkateparkStatus.verified),
                    (2, 20, other, SkateparkStatus.verified),
                    (3, 10, owner, SkateparkStatus.pending),
                    (4, 20, other, SkateparkStatus.pending),
                    (5, 10, owner, SkateparkStatus.pending),
                ):
                    await connection.execute(Skatepark.__table__.insert().values(
                        id=park_id, name=f'Synthetic park {park_id}', country_code='FR',
                        latitude=0.0, longitude=0.0, status=status,
                        created_at=now, created_by_user_id=user_id, created_by_user_uuid=identity,
                    ))
                for visit_id, stable_id, user_id, identity, park_id in (
                    (1, first_visit, 10, owner, 1),
                    (2, second_visit, 20, other, 2),
                ):
                    await connection.execute(CheckIn.__table__.insert().values(
                        id=visit_id, stable_id=stable_id, user_id=user_id,
                        user_uuid=identity, skatepark_id=park_id, timestamp=now,
                    ))
                    await connection.execute(LogbookVisit.__table__.insert().values(
                        user_id=user_id, user_uuid=identity, skatepark_id=park_id,
                        visit_count=1, first_visit=now, last_visit=now,
                    ))
            async with AsyncSession(engine) as session:
                repository = AsyncSkateparkRepository(session)
                self.assertTrue(await repository.has_pending_submission_limit(owner, 2))
                self.assertFalse(await repository.has_pending_submission_limit(owner, 3))
                self.assertFalse(await repository.has_pending_submission_limit(other, 2))
                self.assertFalse(await repository.has_pending_submission_limit(unknown, 1))
                submissions = await repository.get_submissions(owner, 10, None)
                self.assertEqual([park.id for park in submissions], [5, 3, 1])
                self.assertEqual([park.status for park in submissions], [SkateparkStatus.pending, SkateparkStatus.pending, SkateparkStatus.verified])
                self.assertEqual([park.id for park in await repository.get_submissions(owner, 2, None)], [5, 3])
                self.assertEqual([park.id for park in await repository.get_submissions(owner, 2, 3)], [1])
                self.assertEqual([park.id for park in await repository.get_submissions(other, 10, None)], [4, 2])
                self.assertEqual(await repository.get_submissions(unknown, 10, None), [])
                self.assertEqual([park.id for park in await repository.get_verified(10, None, None)], [2, 1])
                own = await repository.get_logbook(owner, 10, None)
                self.assertEqual([entry['park'].id for entry in own], [1])
                self.assertEqual(own[0]['total_visits'], 1)
                self.assertEqual([entry['park'].id for entry in await repository.get_logbook(other, 10, None)], [2])
                self.assertEqual(await repository.get_logbook(unknown, 10, None), [])
                self.assertEqual(await repository.get_logbook(owner, 10, (own[0]['last_visit'], 1)), [])
                visit = await get_check_in_async(session, owner, first_visit)
                self.assertEqual(visit.id, 1)
                self.assertEqual(visit.skatepark.id, 1)
                self.assertIsNone(await get_check_in_async(session, other, first_visit))
                self.assertIsNone(await get_check_in_async(session, owner, second_visit))
                self.assertIsNone(await get_check_in_async(session, unknown, first_visit))
        finally:
            await engine.dispose()
