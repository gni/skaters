"""Local source validation and non-destructive synchronization regressions."""

import json
import tempfile
import unittest
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

import app.models  # Register all mapped classes before constructing parks.
from app.integrations.data_es_sync import SourcePark, load_source
from app.modules.skateparks.models import Skatepark, SkateparkStatus
from app.modules.skateparks.source_sync import sync_official_park_batch
from app.shared.db.base import SQLITE_SCHEMA_MAP


def record(identity='synthetic-1', **changes):
    return SourcePark.model_validate({
        'data_es_id': identity, 'name': 'Synthetic skatepark',
        'latitude': 45.0, 'longitude': 4.0,
        'official_attributes': {'source_updated_on': '2026-01-01', 'lighting': True},
        **changes,
    })


class DataEsSyncTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine('sqlite:///:memory:', execution_options={'schema_translate_map': SQLITE_SCHEMA_MAP})
        with self.engine.begin() as connection:
            connection.exec_driver_sql('CREATE TABLE users (id INTEGER PRIMARY KEY)')
            Skatepark.__table__.create(connection)
        self.session = Session(self.engine, autoflush=False)
        self.addCleanup(self.engine.dispose)
        self.addCleanup(self.session.close)

    def test_preview_rollback_and_idempotent_update_preserve_moderator_edits(self):
        session = self.session
        original = record()
        self.assertEqual(sync_official_park_batch(session, [original])['inserted'], 1)
        session.rollback()
        self.assertIsNone(session.scalar(select(Skatepark.id)))
        self.assertEqual(sync_official_park_batch(session, [original])['inserted'], 1)
        session.commit()
        park = session.scalar(select(Skatepark))
        park_id = park.id
        park.name = 'Moderator name'
        park.latitude = 46.0
        park.listing_state = 'closed'
        park.manual_metadata = True
        session.commit()
        updated = record(name='Different official name', latitude=47.0, official_attributes={'source_updated_on': '2026-02-01', 'lighting': False})
        self.assertEqual(sync_official_park_batch(session, [updated])['attributes_updated'], 1)
        session.commit()
        self.assertEqual(sync_official_park_batch(session, [updated])['unchanged'], 1)
        self.assertEqual(sync_official_park_batch(session, [original])['older_source_skipped'], 1)
        park = session.scalar(select(Skatepark))
        self.assertEqual((park.id, park.name, park.latitude, park.listing_state, park.manual_metadata), (park_id, 'Moderator name', 46.0, 'closed', True))
        self.assertIs(park.official_attributes['lighting'], False)
        self.assertEqual(len(list(session.scalars(select(Skatepark)))), 1)

    def test_proximity_pending_and_closures_are_not_automatically_resolved(self):
        session = self.session
        session.add(Skatepark(name='Pending synthetic park', latitude=45.0, longitude=4.0, status=SkateparkStatus.pending))
        session.commit()
        self.assertEqual(sync_official_park_batch(session, [record()])['proximity_review'], 1)
        pending = session.scalar(select(Skatepark))
        self.assertEqual(pending.status, SkateparkStatus.pending)
        self.assertIsNone(pending.data_es_id)
        closed = record('closed-2', latitude=46.0, official_attributes={'installation_out_of_service': True})
        self.assertEqual(sync_official_park_batch(session, [closed])['closure_review'], 1)
        self.assertEqual(len(list(session.scalars(select(Skatepark)))), 1)

    def test_invalid_and_conflicting_source_records_are_rejected_before_sync(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'source.jsonl'
            first = record().model_dump(mode='json')
            path.write_text(json.dumps(first) + '\n' + json.dumps(first) + '\n', encoding='utf-8')
            self.assertEqual(len(load_source(path)), 1)
            path.write_text(json.dumps(first) + '\n' + json.dumps({**first, 'latitude': 46.0}), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'Conflicting source identifier'):
                load_source(path)
            for invalid in ({**first, 'latitude': '45'}, {**first, 'latitude': 91}, {**first, 'private_email': 'synthetic'}, {**first, 'latitude': 0, 'longitude': 0}):
                path.write_text(json.dumps(invalid), encoding='utf-8')
                with self.assertRaisesRegex(ValueError, 'Invalid source record'):
                    load_source(path)
            path.write_text('{"data_es_id":"one","data_es_id":"two"}', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'Invalid source record'):
                load_source(path)
            self.assertIsNone(self.session.scalar(select(Skatepark.id)))
