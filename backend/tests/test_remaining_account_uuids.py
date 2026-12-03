"""Verify transitional account UUID references without a live database."""

import importlib.util
import io
import unittest
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

path = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "c8e42b719d60_remaining_account_uuids.py"
spec = importlib.util.spec_from_file_location("remaining_account_uuids", path)
assert spec is not None and spec.loader is not None
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class RemainingAccountUUIDTests(unittest.TestCase):
    def test_existing_rows_and_future_writes(self):
        engine = sa.create_engine("sqlite:///:memory:")
        identities = {index: uuid4().hex for index in range(1, 7)}
        try:
            with engine.begin() as connection:
                run = connection.exec_driver_sql
                run("PRAGMA foreign_keys = ON")
                run("PRAGMA recursive_triggers = ON")
                run("CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32) NOT NULL UNIQUE)")
                for account_id, identity in identities.items():
                    run("INSERT INTO users VALUES (?, ?)", (account_id, identity))

                fixtures = {}
                for _schema, table, keys, references in migration.TABLES:
                    definitions = []
                    first = {}
                    for index, (legacy, _stable, nullable) in enumerate(references):
                        definitions.append(f"{legacy} INTEGER REFERENCES users(id)" + ("" if nullable else " NOT NULL"))
                        first[legacy] = None if nullable else index + 1
                    for key in keys:
                        if key not in first:
                            definitions.append(f"{key} TEXT NOT NULL" if key == "kind" else f"{key} INTEGER NOT NULL")
                            first[key] = "location" if key == "kind" else 100
                    definitions.append(f"PRIMARY KEY ({', '.join(keys)})")
                    run(f"CREATE TABLE {table} ({', '.join(definitions)})")
                    columns = ", ".join(first)
                    placeholders = ", ".join("?" for _ in first)
                    run(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", tuple(first.values()))
                    fixtures[table] = first

                with Operations.context(MigrationContext.configure(connection)):
                    migration.upgrade()

                expected_rows = {}
                for _schema, table, keys, references in migration.TABLES:
                    with self.subTest(table=table):
                        first = fixtures[table]
                        def assert_reference_rows():
                            for legacy, stable, _nullable in references:
                                rows = run(f"SELECT {legacy}, {stable} FROM {table}").all()
                                self.assertTrue(rows)
                                for account_id, identity in rows:
                                    self.assertEqual(identity, identities.get(account_id))

                        assert_reference_rows()
                        for legacy, stable, nullable in references:
                            run(f"UPDATE {table} SET {legacy} = 3")
                            first[legacy] = 3
                            assert_reference_rows()
                            run(f"UPDATE {table} SET {stable} = ?", (uuid4().hex,))
                            assert_reference_rows()
                            if nullable:
                                run(f"UPDATE {table} SET {legacy} = NULL")
                                first[legacy] = None
                                assert_reference_rows()
                            with self.assertRaises(sa.exc.IntegrityError):
                                run(f"UPDATE {table} SET {legacy} = 9999")
                            assert_reference_rows()

                        second = {legacy: index + 4 for index, (legacy, _stable, _nullable) in enumerate(references)}
                        for key in keys:
                            if key not in second:
                                second[key] = "location" if key == "kind" else 200
                        columns = ", ".join(second)
                        placeholders = ", ".join("?" for _ in second)
                        run(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", tuple(second.values()))
                        self.assertEqual(run(f"SELECT count(*) FROM {table}").scalar_one(), 2)
                        assert_reference_rows()
                        expected_rows[table] = run(f"SELECT {', '.join(first)} FROM {table} ORDER BY {', '.join(keys)}").all()

                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
                with Operations.context(MigrationContext.configure(connection)):
                    migration.downgrade()
                for _schema, table, keys, _references in migration.TABLES:
                    self.assertEqual(run(f"SELECT {', '.join(fixtures[table])} FROM {table} ORDER BY {', '.join(keys)}").all(), expected_rows[table])
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
        finally:
            engine.dispose()

    def test_postgresql_offline_sql(self):
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            migration.upgrade()
        sql = output.getvalue()
        self.assertEqual(sum(len(references) for _, _, _, references in migration.TABLES), 16)
        for schema, table, _keys, references in migration.TABLES:
            for _legacy, stable, nullable in references:
                self.assertIn(f"ALTER TABLE {schema}.{table} ADD COLUMN {stable} UUID", sql)
                if not nullable:
                    self.assertIn(f"ALTER TABLE {schema}.{table} ALTER COLUMN {stable} SET NOT NULL", sql)
            self.assertIn(f"CREATE TRIGGER trg_{table}_account_uuids", sql)
        self.assertNotIn("DROP TABLE", sql.upper())


if __name__ == "__main__":
    unittest.main()
