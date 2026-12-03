"""Verify the read-only UUID audit on synthetic records."""

import unittest
from uuid import uuid4

from sqlalchemy import create_engine

from app.uuid_integrity import REFERENCES, inconsistent_references


class UUIDIntegrityTests(unittest.TestCase):
    def test_uuid_integrity_detects_all_reference_mismatches(self):
        self.assertEqual(len(REFERENCES), 27)
        for legacy, stable in (('reporter_id', 'reporter_uuid'), ('target_id', 'target_uuid')):
            self.assertIn(('friends', 'account_abuse_reports', 'users', 'users', legacy, stable, False), REFERENCES)
        self.assertIn(
            ('skateparks', 'park_correction_reports', 'users', 'users', 'user_id', 'user_uuid', False),
            REFERENCES,
        )
        self.assertIn(
            ('auth', 'email_change_challenges', 'users', 'users', 'user_id', 'user_uuid', False),
            REFERENCES,
        )
        engine = create_engine('sqlite:///:memory:')
        identities = {'users': uuid4().hex, 'check_ins': uuid4().hex}
        columns = {}
        records = {}
        for table, stable_id in identities.items():
            columns[table] = {'id': 'INTEGER PRIMARY KEY', 'stable_id': 'TEXT'}
            records[table] = {'id': 1, 'stable_id': stable_id}
        for _schema, table, _target_schema, target, legacy, stable, _nullable in REFERENCES:
            columns.setdefault(table, {}).update({legacy: 'INTEGER', stable: 'TEXT'})
            records.setdefault(table, {}).update({legacy: 1, stable: identities[target]})
        try:
            with engine.begin() as connection:
                for table, fields in columns.items():
                    declaration = ', '.join(f'{name} {kind}' for name, kind in fields.items())
                    connection.exec_driver_sql(f'CREATE TABLE {table} ({declaration})')
                    values = records[table]
                    names = ', '.join(values)
                    placeholders = ', '.join('?' for _ in values)
                    connection.exec_driver_sql(f'INSERT INTO {table} ({names}) VALUES ({placeholders})', tuple(values.values()))
                self.assertEqual(inconsistent_references(connection), {})
                for schema, table, _target_schema, target, legacy, stable, nullable in REFERENCES:
                    with self.subTest(table=table, column=stable):
                        key = f'{schema}.{table}.{stable}'
                        connection.exec_driver_sql(f'UPDATE {table} SET {stable} = ?', (uuid4().hex,))
                        self.assertEqual(inconsistent_references(connection), {key: 1})
                        connection.exec_driver_sql(f'UPDATE {table} SET {stable} = NULL')
                        self.assertEqual(inconsistent_references(connection), {key: 1})
                        connection.exec_driver_sql(f'UPDATE {table} SET {legacy} = 999, {stable} = ?', (identities[target],))
                        self.assertEqual(inconsistent_references(connection), {key: 1})
                        connection.exec_driver_sql(f'UPDATE {table} SET {legacy} = NULL, {stable} = NULL')
                        self.assertEqual(inconsistent_references(connection), {} if nullable else {key: 1})
                        connection.exec_driver_sql(f'UPDATE {table} SET {legacy} = 1, {stable} = ?', (identities[target],))
                self.assertEqual(inconsistent_references(connection), {})
        finally:
            engine.dispose()
