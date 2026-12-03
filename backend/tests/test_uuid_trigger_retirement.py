"""Verify retirement of synchronization without losing reference integrity."""

import importlib.util
import io
import unittest
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"


def load(name):
    spec = importlib.util.spec_from_file_location(name, VERSIONS / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


checkins = load("6d91c4e82a70_checkin_uuid_references")
accounts = load("c8e42b719d60_remaining_account_uuids")
retirement = load("d7b93e1a6240_explicit_uuid_references")


class UUIDTriggerRetirementTests(unittest.TestCase):
    def test_retirement_preserves_records_and_requires_explicit_values(self):
        engine = sa.create_engine("sqlite:///:memory:")
        owner, visit, wrong = uuid4().hex, uuid4().hex, uuid4().hex
        try:
            with engine.begin() as connection:
                run = connection.exec_driver_sql
                run("PRAGMA foreign_keys = ON")
                run("PRAGMA recursive_triggers = ON")
                run("CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id CHAR(32) NOT NULL UNIQUE)")
                run("CREATE TABLE check_ins (id INTEGER PRIMARY KEY, stable_id CHAR(32) NOT NULL UNIQUE)")
                run("INSERT INTO users VALUES (1, ?)", (owner,))
                run("INSERT INTO check_ins VALUES (10, ?)", (visit,))
                definitions = {}
                fixtures = {}
                for _schema, table, keys, _suffix, _target_schema, target, references in retirement.GROUPS:
                    columns = definitions.setdefault(table, {})
                    row = fixtures.setdefault(table, {})
                    for legacy, _stable, nullable in references:
                        columns[legacy] = f"INTEGER REFERENCES {target}(id)" + ("" if nullable else " NOT NULL")
                        row[legacy] = 1 if target == "users" else 10
                    for key in keys:
                        if key not in columns:
                            columns[key] = "TEXT NOT NULL" if key == "kind" else "INTEGER NOT NULL"
                            row[key] = "location" if key == "kind" else 100
                    columns["PRIMARY KEY"] = f"({', '.join(keys)})"
                for table, columns in definitions.items():
                    primary_key = columns.pop("PRIMARY KEY")
                    declarations = [f"{name} {definition}" for name, definition in columns.items()]
                    declarations.append(f"PRIMARY KEY {primary_key}")
                    run(f"CREATE TABLE {table} ({', '.join(declarations)})")
                    row = fixtures[table]
                    run(f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join('?' for _ in row)})", tuple(row.values()))
                with Operations.context(MigrationContext.configure(connection)):
                    checkins.upgrade()
                    accounts.upgrade()
                    before = {table: run(f"SELECT * FROM {table}").all() for table in definitions}
                    retirement.upgrade()
                for table, rows in before.items():
                    self.assertEqual(run(f"SELECT * FROM {table}").all(), rows)
                for _schema, table, _keys, suffix, _target_schema, target, references in retirement.GROUPS:
                    with self.subTest(table=table, suffix=suffix):
                        for legacy, stable, nullable in references:
                            expected = owner if target == "users" else visit
                            legacy_id = 1 if target == "users" else 10
                            with self.assertRaises(sa.exc.IntegrityError):
                                run(f"UPDATE {table} SET {stable} = ?", (wrong,))
                            with self.assertRaises(sa.exc.IntegrityError):
                                run(f"UPDATE {table} SET {stable} = NULL")
                            self.assertEqual(run(f"SELECT {stable} FROM {table}").scalar_one(), expected)
                            if nullable:
                                run(f"UPDATE {table} SET {legacy} = NULL, {stable} = NULL")
                                self.assertIsNone(run(f"SELECT {stable} FROM {table}").scalar_one())
                                run(f"UPDATE {table} SET {legacy} = ?, {stable} = ?", (legacy_id, expected))
                with self.assertRaises(sa.exc.IntegrityError):
                    run("INSERT INTO auth_sessions (id, user_id) VALUES (200, 1)")
                run("INSERT INTO auth_sessions (id, user_id, user_uuid) VALUES (200, 1, ?)", (owner,))
                with self.assertRaises(sa.exc.IntegrityError):
                    run("UPDATE users SET stable_id = ?", (wrong,))
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
                with Operations.context(MigrationContext.configure(connection)):
                    retirement.downgrade()
                run("INSERT INTO auth_sessions (id, user_id) VALUES (300, 1)")
                self.assertEqual(run("SELECT user_uuid FROM auth_sessions WHERE id = 300").scalar_one(), owner)
                run("UPDATE profiles SET last_check_in_uuid = ?", (wrong,))
                self.assertEqual(run("SELECT last_check_in_uuid FROM profiles").scalar_one(), visit)
                self.assertEqual(run("PRAGMA foreign_key_check").all(), [])
        finally:
            engine.dispose()

    def test_postgresql_offline_sql(self):
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            retirement.upgrade()
        sql = output.getvalue()
        self.assertIn("LOCK TABLE", sql)
        self.assertIn("IS DISTINCT FROM", sql)
        for schema, table, _keys, suffix, _target_schema, _target_table, _references in retirement.GROUPS:
            self.assertIn(f"DROP FUNCTION {schema}.sync_{table}_{suffix}()", sql)
            self.assertIn(f"CREATE TRIGGER trg_{table}_{suffix}_validate", sql)
        self.assertNotIn("INTO NEW.", sql)
        self.assertNotIn("DROP TABLE", sql.upper())
        self.assertNotIn("DROP COLUMN", sql.upper())


if __name__ == "__main__":
    unittest.main()
