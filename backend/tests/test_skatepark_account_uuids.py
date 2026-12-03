"""Verify stable skatepark ownership and atomic logbook aggregation."""

import importlib.util
import io
import unittest
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

path = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "b4a83e71c602_skatepark_account_uuids.py"
spec = importlib.util.spec_from_file_location("skatepark_account_uuids", path)
assert spec is not None and spec.loader is not None
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class SkateparkAccountUUIDTests(unittest.TestCase):
    def test_existing_records_and_logbook_updates(self):
        engine = sa.create_engine("sqlite:///:memory:")
        owner, other = uuid4().hex, uuid4().hex
        try:
            with engine.begin() as connection:
                run = connection.exec_driver_sql
                run("PRAGMA foreign_keys = ON")
                run("CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32) NOT NULL UNIQUE)")
                run("CREATE TABLE skateparks (id INTEGER PRIMARY KEY, created_by_user_id INTEGER REFERENCES users(id), status TEXT NOT NULL)")
                run("CREATE TABLE check_ins (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), skatepark_id INTEGER NOT NULL REFERENCES skateparks(id), timestamp TEXT NOT NULL)")
                run("CREATE TABLE favorite_parks (user_id INTEGER REFERENCES users(id), park_id INTEGER REFERENCES skateparks(id), PRIMARY KEY(user_id, park_id))")
                run("CREATE TABLE logbook_visits (user_id INTEGER REFERENCES users(id), skatepark_id INTEGER REFERENCES skateparks(id), visit_count INTEGER NOT NULL, first_visit TEXT, last_visit TEXT, PRIMARY KEY(user_id, skatepark_id))")
                run("""CREATE TRIGGER logbook_check_in_insert AFTER INSERT ON check_ins BEGIN
                    INSERT INTO logbook_visits VALUES (NEW.user_id, NEW.skatepark_id, 1, NEW.timestamp, NEW.timestamp)
                    ON CONFLICT(user_id, skatepark_id) DO UPDATE SET visit_count = visit_count + 1,
                        first_visit = min(first_visit, excluded.first_visit), last_visit = max(last_visit, excluded.last_visit);
                END""")
                run("INSERT INTO users VALUES (1, ?), (2, ?)", (owner, other))
                run("INSERT INTO skateparks VALUES (10, 1, 'verified'), (20, NULL, 'verified')")
                run("INSERT INTO favorite_parks VALUES (1, 10)")
                run("INSERT INTO check_ins VALUES (100, 1, 10, '2026-01-02')")
                with Operations.context(MigrationContext.configure(connection)):
                    migration.upgrade()
                self.assertEqual(run("SELECT created_by_user_uuid FROM skateparks ORDER BY id").scalars().all(), [owner, None])
                self.assertEqual(run("SELECT user_uuid FROM favorite_parks").scalar_one(), owner)
                self.assertEqual(run("SELECT user_uuid FROM check_ins").scalar_one(), owner)
                run("INSERT INTO check_ins (id, user_id, skatepark_id, timestamp, user_uuid) VALUES (101, 1, 10, '2026-01-03', ?), (102, 1, 10, '2026-01-01', ?)", (owner, owner))
                self.assertEqual(run("SELECT user_uuid, visit_count, first_visit, last_visit FROM logbook_visits").one(), (owner, 3, '2026-01-01', '2026-01-03'))
                with self.assertRaises(sa.exc.IntegrityError):
                    run("INSERT INTO check_ins (id, user_id, skatepark_id, timestamp, user_uuid) VALUES (103, 1, 10, '2026-01-04', ?)", (other,))
                self.assertEqual(run("SELECT count(*) FROM check_ins").scalar_one(), 3)
                self.assertEqual(run("SELECT visit_count FROM logbook_visits").scalar_one(), 3)
                with self.assertRaises(sa.exc.IntegrityError):
                    run("INSERT INTO favorite_parks (user_id, park_id) VALUES (2, 10)")
                with self.assertRaises(sa.exc.IntegrityError):
                    run("INSERT INTO skateparks (id, created_by_user_id, status) VALUES (30, 2, 'pending')")
                run("INSERT INTO check_ins (id, user_id, skatepark_id, timestamp, user_uuid) VALUES (104, 2, 10, '2026-01-04', ?)", (other,))
                self.assertEqual(run("SELECT user_uuid, visit_count FROM logbook_visits ORDER BY user_id").all(), [(owner, 3), (other, 1)])
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
                with Operations.context(MigrationContext.configure(connection)):
                    migration.downgrade()
                run("INSERT INTO check_ins VALUES (105, 1, 10, '2026-01-05')")
                self.assertEqual(run("SELECT user_id, visit_count FROM logbook_visits ORDER BY user_id").all(), [(1, 4), (2, 1)])
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
        finally:
            engine.dispose()

    def test_postgresql_offline_sql(self):
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            migration.upgrade()
        sql = output.getvalue()
        self.assertIn("ALTER TABLE skateparks.check_ins ADD COLUMN user_uuid UUID", sql)
        self.assertIn("ALTER TABLE skateparks.logbook_visits ALTER COLUMN user_uuid SET NOT NULL", sql)
        self.assertIn("CREATE OR REPLACE FUNCTION skateparks.record_logbook_visit()", sql)
        self.assertIn("NEW.user_uuid", sql)
        self.assertIn("WHERE visits.user_uuid = excluded.user_uuid", sql)
        self.assertNotIn("DROP TABLE", sql.upper())


if __name__ == "__main__":
    unittest.main()
