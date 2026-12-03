"""Verify non-destructive correction migrations and immutable report ownership."""

import importlib.util
import io
import unittest
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

path = Path(__file__).resolve().parents[1] / 'alembic' / 'versions' / 'b9d53f82e714_park_correction_reports.py'
spec = importlib.util.spec_from_file_location('park_correction_migration', path)
assert spec is not None and spec.loader is not None
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class ParkCorrectionMigrationTests(unittest.TestCase):
    def test_existing_parks_and_report_identity_constraints(self):
        engine = sa.create_engine('sqlite:///:memory:')
        owner, other = uuid4().hex, uuid4().hex
        try:
            with engine.begin() as connection:
                run = connection.exec_driver_sql
                run('PRAGMA foreign_keys = ON')
                run('CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32) NOT NULL UNIQUE)')
                run('CREATE TABLE skateparks (id INTEGER PRIMARY KEY, name TEXT NOT NULL, latitude FLOAT NOT NULL, longitude FLOAT NOT NULL)')
                run('CREATE TABLE check_ins (id INTEGER PRIMARY KEY, skatepark_id INTEGER NOT NULL REFERENCES skateparks(id))')
                run('INSERT INTO users VALUES (1, ?), (2, ?)', (owner, other))
                run("INSERT INTO skateparks VALUES (10, 'Synthetic park', 45, 4)")
                run('INSERT INTO check_ins VALUES (100, 10)')
                with Operations.context(MigrationContext.configure(connection)):
                    migration.upgrade()
                self.assertEqual(run('SELECT listing_state, manual_metadata FROM skateparks WHERE id = 10').one(), ('active', 0))
                insert = """INSERT INTO park_correction_reports
                    (user_id, user_uuid, park_id, category, park_snapshot, created_at, expires_at)
                    VALUES (?, ?, 10, 'wrong_name', '{}', '2026-01-01', '2026-04-01')"""
                with self.assertRaises(sa.exc.IntegrityError):
                    run(insert, (1, other))
                run(insert, (1, owner))
                first_id = run('SELECT id FROM park_correction_reports').scalar_one()
                with self.assertRaises(sa.exc.IntegrityError):
                    run(insert, (1, owner))
                with self.assertRaises(sa.exc.IntegrityError):
                    run('UPDATE park_correction_reports SET user_uuid = ?', (other,))
                with self.assertRaises(sa.exc.IntegrityError):
                    run('UPDATE park_correction_reports SET suggested_latitude = 45')
                with self.assertRaises(sa.exc.IntegrityError):
                    run("UPDATE skateparks SET listing_state = 'invalid' WHERE id = 10")
                run('DELETE FROM park_correction_reports')
                run(insert, (1, owner))
                self.assertGreater(run('SELECT id FROM park_correction_reports').scalar_one(), first_id)
                run("UPDATE skateparks SET listing_state = 'closed', manual_metadata = 1 WHERE id = 10")
                self.assertEqual(run('SELECT skatepark_id FROM check_ins WHERE id = 100').scalar_one(), 10)
                self.assertEqual(run('PRAGMA foreign_key_check').all(), [])
                with Operations.context(MigrationContext.configure(connection)):
                    migration.downgrade()
                self.assertEqual(run('SELECT id, name, latitude, longitude FROM skateparks').one(), (10, 'Synthetic park', 45, 4))
                self.assertEqual(run('SELECT id, skatepark_id FROM check_ins').one(), (100, 10))
                self.assertEqual(run('PRAGMA foreign_key_check').all(), [])
        finally:
            engine.dispose()

    def test_postgresql_offline_sql(self):
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name='postgresql', opts={'as_sql': True, 'output_buffer': output})
        with Operations.context(context):
            migration.upgrade()
        sql = output.getvalue()
        self.assertIn('ALTER TABLE skateparks.skateparks ADD COLUMN listing_state', sql)
        self.assertIn('ALTER TABLE skateparks.skateparks ADD COLUMN manual_metadata', sql)
        self.assertIn('CREATE TABLE skateparks.park_correction_reports', sql)
        self.assertIn('CREATE UNIQUE INDEX ux_park_corrections_owner_park', sql)
        self.assertIn('CREATE FUNCTION skateparks.validate_park_correction_identity()', sql)
        self.assertIn('SET search_path = pg_catalog, pg_temp', sql)
        self.assertIn('u.stable_id = NEW.user_uuid', sql)
        self.assertIn('GRANT SELECT, INSERT, DELETE ON skateparks.park_correction_reports TO skaters_runtime', sql)
        self.assertIn('GRANT USAGE, SELECT ON SEQUENCE skateparks.park_correction_reports_id_seq TO skaters_runtime', sql)
        self.assertIn('GRANT UPDATE (name, latitude, longitude, listing_state, manual_metadata)', sql)
        self.assertNotIn('DROP TABLE', sql.upper())
