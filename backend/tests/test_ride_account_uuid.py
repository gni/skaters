"""Focused regression for stable ride ownership."""

import importlib.util
import io
import unittest
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

path = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "91be27c4a650_ride_account_uuid.py"
spec = importlib.util.spec_from_file_location("ride_account_uuid", path)
assert spec is not None and spec.loader is not None
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class RideAccountUUIDTests(unittest.TestCase):
    def test_existing_rides_and_new_ownership(self):
        engine = sa.create_engine("sqlite:///:memory:")
        first, second = uuid4().hex, uuid4().hex
        try:
            with engine.begin() as connection:
                run = connection.exec_driver_sql
                run("PRAGMA foreign_keys = ON")
                run("CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32) NOT NULL UNIQUE)")
                run("CREATE TABLE free_rides (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), client_ride_id VARCHAR(36), UNIQUE(user_id, client_ride_id))")
                run("INSERT INTO users VALUES (1, ?), (2, ?)", (first, second))
                run("INSERT INTO free_rides VALUES (10, 1, 'retry'), (20, 2, 'retry')")
                with Operations.context(MigrationContext.configure(connection)):
                    migration.upgrade()
                self.assertEqual(run("SELECT id, user_id, user_uuid, client_ride_id FROM free_rides ORDER BY id").all(), [(10, 1, first, 'retry'), (20, 2, second, 'retry')])
                run("INSERT INTO free_rides (id, user_id, user_uuid, client_ride_id) VALUES (30, 1, ?, 'new')", (first,))
                with self.assertRaises(sa.exc.IntegrityError):
                    run("INSERT INTO free_rides (id, user_id, client_ride_id) VALUES (40, 1, 'missing')")
                with self.assertRaises(sa.exc.IntegrityError):
                    run("UPDATE free_rides SET user_uuid = NULL WHERE id = 30")
                with self.assertRaises(sa.exc.IntegrityError):
                    run("INSERT INTO free_rides (id, user_id, user_uuid, client_ride_id) VALUES (40, 1, ?, 'retry')", (first,))
                self.assertEqual(run("SELECT id FROM free_rides WHERE user_uuid = ? ORDER BY id", (first,)).scalars().all(), [10, 30])
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
                with Operations.context(MigrationContext.configure(connection)):
                    migration.downgrade()
                self.assertEqual(run("SELECT id, user_id, client_ride_id FROM free_rides ORDER BY id").all(), [(10, 1, 'retry'), (20, 2, 'retry'), (30, 1, 'new')])
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
        finally:
            engine.dispose()

    def test_postgresql_offline_sql(self):
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            migration.upgrade()
        sql = output.getvalue()
        self.assertIn("ALTER TABLE rides.free_rides ADD COLUMN user_uuid UUID", sql)
        self.assertIn("SELECT stable_id FROM users.users", sql)
        self.assertIn("ALTER TABLE rides.free_rides ALTER COLUMN user_uuid SET NOT NULL", sql)
        self.assertIn("CREATE UNIQUE INDEX ux_free_rides_user_uuid_client_ride_id", sql)
        self.assertNotIn("DROP TABLE", sql.upper())


if __name__ == "__main__":
    unittest.main()
