"""Focused regression for the additive stable identity migration."""

import importlib.util
import io
import unittest
from pathlib import Path
from uuid import UUID, RFC_4122

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "alembic" / "versions" / "2c7a61e94b35_stable_domain_identities.py"
)
spec = importlib.util.spec_from_file_location("stable_domain_identities", MIGRATION)
assert spec is not None and spec.loader is not None
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class StableIdentityTests(unittest.TestCase):
    def test_existing_rows_and_future_inserts(self):
        engine = sa.create_engine("sqlite:///:memory:")
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql("PRAGMA foreign_keys = ON")
                connection.exec_driver_sql("CREATE TABLE users (id INTEGER PRIMARY KEY)")
                connection.exec_driver_sql("CREATE TABLE check_ins (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id))")
                connection.exec_driver_sql("INSERT INTO users (id) VALUES (10), (20)")
                connection.exec_driver_sql("INSERT INTO check_ins (id, user_id) VALUES (30, 10), (40, 20)")
                with Operations.context(MigrationContext.configure(connection)):
                    migration.upgrade()

                connection.exec_driver_sql("INSERT INTO users (id) VALUES (50)")
                connection.exec_driver_sql("INSERT INTO check_ins (id, user_id) VALUES (60, 50)")
                for table, expected in (("users", [10, 20, 50]), ("check_ins", [30, 40, 60])):
                    rows = connection.exec_driver_sql(f"SELECT id, stable_id FROM {table} ORDER BY id").all()
                    self.assertEqual([row.id for row in rows], expected)
                    identities = [UUID(row.stable_id) for row in rows]
                    self.assertEqual(len(set(identities)), 3)
                    self.assertTrue(all(value.version == 4 and value.variant == RFC_4122 for value in identities))
                    for row in rows:
                        self.assertEqual(len(row.stable_id), 32)
                    with self.assertRaises(sa.exc.IntegrityError):
                        connection.execute(sa.text(f"UPDATE {table} SET stable_id = :identity WHERE id = :id"), {"identity": rows[0].stable_id, "id": rows[1].id})
                    with self.assertRaises(sa.exc.IntegrityError):
                        connection.exec_driver_sql(f"UPDATE {table} SET stable_id = NULL WHERE id = {expected[0]}")
                    self.assertEqual(connection.exec_driver_sql(f"SELECT id, stable_id FROM {table} ORDER BY id").all(), rows)

                self.assertEqual(connection.exec_driver_sql("SELECT user_id FROM check_ins ORDER BY id").scalars().all(), [10, 20, 50])
                self.assertEqual(connection.exec_driver_sql("PRAGMA foreign_key_check").all(), [])
                self.assertEqual(connection.exec_driver_sql("PRAGMA foreign_keys").scalar_one(), 1)
        finally:
            engine.dispose()

    def test_postgresql_offline_sql(self):
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            migration.upgrade()
        sql = output.getvalue()
        for table in ("users.users", "skateparks.check_ins"):
            self.assertIn(f"ALTER TABLE {table} ADD COLUMN stable_id UUID", sql)
            self.assertIn(f"UPDATE {table} SET stable_id = pg_catalog.gen_random_uuid()", sql)
            self.assertIn(f"ALTER TABLE {table} ALTER COLUMN stable_id SET NOT NULL", sql)
        self.assertIn("CREATE UNIQUE INDEX ux_users_stable_id", sql)
        self.assertIn("CREATE UNIQUE INDEX ux_check_ins_stable_id", sql)
        self.assertNotIn("DROP TABLE", sql.upper())


if __name__ == "__main__":
    unittest.main()
