"""Focused tests for the final transitional identity guards."""

import importlib.util
import io
import unittest
from pathlib import Path
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError


def migration_module():
    path = Path(__file__).resolve().parents[1] / 'alembic' / 'versions' / 'f2a84c619e73_complete_identity_guards.py'
    spec = importlib.util.spec_from_file_location('complete_identity_guards', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class CompleteIdentityGuardTests(unittest.TestCase):
    def test_complete_identity_guards_sqlite(self):
        migration = migration_module()
        engine = create_engine('sqlite:///:memory:')
        owner, other, visit = (uuid4().hex for _ in range(3))
        try:
            with engine.begin() as connection:
                run = connection.exec_driver_sql
                run('CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id TEXT UNIQUE NOT NULL)')
                run('INSERT INTO users VALUES (1, ?), (2, ?)', (owner, other))
                for _, table, legacy, stable, _ in migration.REFERENCES:
                    identity = ', stable_id TEXT UNIQUE NOT NULL' if table == 'check_ins' else ''
                    run(f'CREATE TABLE {table} (id INTEGER PRIMARY KEY, {legacy} INTEGER, {stable} TEXT{identity})')
                    if table == 'check_ins':
                        run(f'INSERT INTO {table} VALUES (1, 1, ?, ?)', (owner, visit))
                    else:
                        run(f'INSERT INTO {table} VALUES (1, 1, ?)', (owner,))
                context = MigrationContext.configure(connection)
                with Operations.context(context):
                    migration.upgrade()
                for table in ('users', 'check_ins'):
                    run(f'UPDATE {table} SET id = id')
                    with self.assertRaises(IntegrityError):
                        run(f'UPDATE {table} SET id = 100 WHERE id = 1')
                    with self.assertRaises(IntegrityError):
                        run(f'UPDATE {table} SET rowid = 101 WHERE id = 1')
                    self.assertEqual(run(f'SELECT count(*) FROM {table} WHERE id = 1').scalar_one(), 1)
                for _, table, legacy, stable, nullable in migration.REFERENCES:
                    with self.subTest(table=table):
                        with self.assertRaises(IntegrityError):
                            run(f'UPDATE {table} SET {stable} = ?', (other,))
                        with self.assertRaises(IntegrityError):
                            run(f'UPDATE {table} SET {legacy} = 999')
                        with self.assertRaises(IntegrityError):
                            run(f'UPDATE {table} SET {stable} = NULL')
                        with self.assertRaises(IntegrityError):
                            run(f'UPDATE {table} SET {legacy} = NULL')
                        run(f'UPDATE {table} SET {legacy} = 2, {stable} = ?', (other,))
                        run(f'UPDATE {table} SET {legacy} = 1, {stable} = ?', (owner,))
                        if nullable:
                            run(f'UPDATE {table} SET {legacy} = NULL, {stable} = NULL')
                            run(f'UPDATE {table} SET {legacy} = 1, {stable} = ?', (owner,))
                        columns = f'id, {legacy}, {stable}'
                        values = (2, 1, other)
                        if table == 'check_ins':
                            columns += ', stable_id'
                            values += (uuid4().hex,)
                        placeholders = ', '.join('?' for _ in values)
                        with self.assertRaises(IntegrityError):
                            run(f'INSERT INTO {table} ({columns}) VALUES ({placeholders})', values)
                with Operations.context(context):
                    migration.downgrade()
                run('UPDATE users SET id = 100 WHERE id = 1')
                run('UPDATE free_rides SET user_uuid = ?', (other,))
                self.assertEqual(run('SELECT count(*) FROM users WHERE id = 100').scalar_one(), 1)
        finally:
            engine.dispose()

    def test_identity_guard_preflight_rejects_existing_mismatch(self):
        migration = migration_module()
        engine = create_engine('sqlite:///:memory:')
        owner, other = uuid4().hex, uuid4().hex
        try:
            with engine.begin() as connection:
                run = connection.exec_driver_sql
                run('CREATE TABLE users (id INTEGER PRIMARY KEY, stable_id TEXT NOT NULL)')
                run('INSERT INTO users VALUES (1, ?), (2, ?)', (owner, other))
                for _, table, legacy, stable, _ in migration.REFERENCES:
                    run(f'CREATE TABLE {table} (id INTEGER PRIMARY KEY, {legacy} INTEGER, {stable} TEXT)')
                    run(f'INSERT INTO {table} VALUES (1, 1, ?)', (owner,))
                run('UPDATE free_rides SET user_uuid = ?', (other,))
                context = MigrationContext.configure(connection)
                with Operations.context(context), self.assertRaises(IntegrityError):
                    migration.upgrade()
                self.assertEqual(run('SELECT user_uuid FROM free_rides').scalar_one(), other)
                self.assertEqual(run("SELECT count(*) FROM sqlite_master WHERE type = 'trigger'").scalar_one(), 0)
        finally:
            engine.dispose()

    def test_complete_identity_guards_postgres_offline(self):
        migration = migration_module()
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name='postgresql', opts={
            'as_sql': True, 'output_buffer': output,
        })
        with Operations.context(context):
            migration.upgrade()
            migration.downgrade()
        sql = output.getvalue()
        self.assertIn('LOCK TABLE', sql)
        self.assertIn('NEW.id IS DISTINCT FROM OLD.id', sql)
        self.assertIn('users.users AS account', sql)
        self.assertIn('SET search_path = pg_catalog, pg_temp', sql)
        for schema, table, *_ in migration.REFERENCES:
            self.assertIn(f'CREATE FUNCTION {schema}.validate_{table}_account_uuids()', sql)
            self.assertIn(f'DROP FUNCTION {schema}.validate_{table}_account_uuids()', sql)
        self.assertNotIn('DROP TABLE', sql)
        self.assertNotIn('DROP CONSTRAINT', sql)
