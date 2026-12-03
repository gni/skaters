"""Index verified skatepark name searches without an external search service.

PostgreSQL requires its bundled pg_trgm extension. The migration role must
be permitted to install it, or the database operator must install it first
in the public schema. No extension is needed for SQLite tests.
"""

from alembic import op

revision = 'd8f31a62c907'
down_revision = 'c4e19a72f806'
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().dialect.name != 'postgresql':
        return
    op.execute('CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public')
    op.execute(r"""
        CREATE FUNCTION skateparks.normalize_park_search(value text)
        RETURNS text
        LANGUAGE sql
        IMMUTABLE STRICT PARALLEL SAFE
        SET search_path = pg_catalog
        AS $$
            SELECT btrim(lower(regexp_replace(normalize(value, NFD),
                U&'([A-Za-z])[\0300-\036F]+', chr(92) || '1', 'g')))
        $$
    """)
    op.execute("""
        CREATE INDEX ix_skateparks_verified_name_trgm
        ON skateparks.skateparks USING gin
        (skateparks.normalize_park_search(name) public.gin_trgm_ops)
        WHERE status = 'verified'
    """)


def downgrade():
    if op.get_context().dialect.name != 'postgresql':
        return
    op.execute('DROP INDEX skateparks.ix_skateparks_verified_name_trgm')
    op.execute('DROP FUNCTION skateparks.normalize_park_search(text)')
    # Do not remove pg_trgm: other applications may depend on the extension.
