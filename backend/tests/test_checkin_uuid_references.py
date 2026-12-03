"""Focused tests for the transitional UUID reference migration."""

import importlib.util
import io
import unittest
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"


def load_migration(name):
    spec = importlib.util.spec_from_file_location(name, VERSIONS / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


identities = load_migration("2c7a61e94b35_stable_domain_identities")
references = load_migration("6d91c4e82a70_checkin_uuid_references")


class CheckInUUIDReferenceTests(unittest.TestCase):
    def test_existing_references_and_mutations(self):
        engine = sa.create_engine("sqlite:///:memory:")
        try:
            with engine.begin() as connection:
                run = connection.exec_driver_sql
                run("PRAGMA foreign_keys = ON")
                run("PRAGMA recursive_triggers = ON")
                run("CREATE TABLE users (id INTEGER PRIMARY KEY)")
                run("CREATE TABLE check_ins (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id))")
                run("CREATE TABLE profiles (id INTEGER PRIMARY KEY, last_check_in_id INTEGER REFERENCES check_ins(id))")
                run("CREATE TABLE guardian_links (skater_id INTEGER PRIMARY KEY REFERENCES users(id), shared_check_in_id INTEGER REFERENCES check_ins(id))")
                run("INSERT INTO users (id) VALUES (1), (2)")
                run("INSERT INTO check_ins (id, user_id) VALUES (10, 1), (20, 1)")
                run("INSERT INTO profiles VALUES (1, 10), (2, NULL)")
                run("INSERT INTO guardian_links VALUES (1, 10), (2, NULL)")
                with Operations.context(MigrationContext.configure(connection)):
                    identities.upgrade()
                    references.upgrade()

                first = run("SELECT stable_id FROM check_ins WHERE id = 10").scalar_one()
                second = run("SELECT stable_id FROM check_ins WHERE id = 20").scalar_one()
                self.assertNotEqual(first, second)

                for _schema, table, key, legacy, stable in references.REFERENCES:
                    def read_reference(row_id):
                        return run(f"SELECT {legacy}, {stable} FROM {table} WHERE {key} = ?", (row_id,)).one()

                    self.assertEqual(read_reference(1), (10, first))
                    self.assertEqual(read_reference(2), (None, None))
                    run(f"UPDATE {table} SET {legacy} = 20 WHERE {key} = 1")
                    self.assertEqual(read_reference(1), (20, second))
                    run(f"UPDATE {table} SET {stable} = ? WHERE {key} = 1", (uuid4().hex,))
                    self.assertEqual(read_reference(1), (20, second))
                    run(f"UPDATE {table} SET {legacy} = NULL WHERE {key} = 1")
                    self.assertEqual(read_reference(1), (None, None))
                    run(f"UPDATE {table} SET {legacy} = 10 WHERE {key} = 2")
                    self.assertEqual(read_reference(2), (10, first))

                run("INSERT INTO users (id) VALUES (3)")
                run("INSERT INTO check_ins (id, user_id) VALUES (30, 3)")
                third = run("SELECT stable_id FROM check_ins WHERE id = 30").scalar_one()
                run("INSERT INTO profiles (id, last_check_in_id) VALUES (3, 30)")
                run("INSERT INTO guardian_links (skater_id, shared_check_in_id) VALUES (3, 30)")
                self.assertEqual(run("SELECT last_check_in_uuid FROM profiles WHERE id = 3").scalar_one(), third)
                self.assertEqual(run("SELECT shared_check_in_uuid FROM guardian_links WHERE skater_id = 3").scalar_one(), third)
                for table in ("users", "check_ins"):
                    with self.assertRaises(sa.exc.IntegrityError):
                        run(f"UPDATE {table} SET stable_id = ?", (uuid4().hex,))
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])

                # The transition can be removed without deleting legacy references.
                with Operations.context(MigrationContext.configure(connection)):
                    references.downgrade()
                self.assertEqual(run("SELECT last_check_in_id FROM profiles WHERE id = 3").scalar_one(), 30)
                self.assertEqual(run("SELECT shared_check_in_id FROM guardian_links WHERE skater_id = 3").scalar_one(), 30)
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
        finally:
            engine.dispose()


    def test_postgresql_offline_sql(self):
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            references.upgrade()
        sql = output.getvalue()
        self.assertIn("ALTER TABLE users.profiles ADD COLUMN last_check_in_uuid UUID", sql)
        self.assertIn("ALTER TABLE guardians.guardian_links ADD COLUMN shared_check_in_uuid UUID", sql)
        self.assertIn("FROM skateparks.check_ins", sql)
        self.assertIn("CREATE TRIGGER trg_profiles_last_check_in_uuid", sql)
        self.assertIn("CREATE TRIGGER trg_guardian_links_shared_check_in_uuid", sql)
        self.assertNotIn("DROP TABLE", sql.upper())


if __name__ == "__main__":
    unittest.main()
