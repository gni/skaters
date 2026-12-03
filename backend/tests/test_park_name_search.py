"""Check search normalization and the PostgreSQL migration's emitted SQL."""

import importlib.util
import io
from pathlib import Path
import unittest

from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.shared.search_text import normalize_search_text


path = Path(__file__).resolve().parents[1] / 'alembic' / 'versions' / 'd8f31a62c907_park_name_search.py'
spec = importlib.util.spec_from_file_location('park_name_search', path)
assert spec is not None and spec.loader is not None
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class ParkNameSearchTests(unittest.TestCase):
    def test_normalization(self):
        self.assertEqual(normalize_search_text(' ÉCOLE '), 'ecole')
        self.assertEqual(normalize_search_text('E\u0301cole'), 'ecole')
        self.assertEqual(normalize_search_text('São João'), 'sao joao')
        self.assertEqual(normalize_search_text('100%_!'), '100%_!')
        self.assertEqual(normalize_search_text('東京'), '東京')

    def test_postgresql_offline_sql(self):
        output = io.StringIO()
        context = MigrationContext.configure(dialect_name='postgresql', opts={'as_sql': True, 'output_buffer': output})
        with Operations.context(context):
            migration.upgrade()
            migration.downgrade()
        sql = output.getvalue()
        self.assertIn('CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public', sql)
        self.assertIn('IMMUTABLE STRICT PARALLEL SAFE', sql)
        self.assertIn('skateparks.normalize_park_search(name) public.gin_trgm_ops', sql)
        self.assertIn("WHERE status = 'verified'", sql)
        self.assertIn('DROP INDEX skateparks.ix_skateparks_verified_name_trgm', sql)
        self.assertNotIn('DROP EXTENSION', sql.upper())
        self.assertNotIn('DROP TABLE', sql.upper())
