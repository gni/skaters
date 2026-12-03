"""Private park corrections and non-destructive listing state."""

import sqlalchemy as sa
from alembic import op

revision = 'b9d53f82e714'
down_revision = 'a8c42e71d603'
branch_labels = None
depends_on = None

TABLE = 'park_correction_reports'


def upgrade():
    postgres = op.get_context().dialect.name == 'postgresql'
    schema = 'skateparks' if postgres else None
    op.add_column('skateparks', sa.Column('listing_state', sa.String(16), nullable=False, server_default='active'), schema=schema)
    op.add_column('skateparks', sa.Column('manual_metadata', sa.Boolean(), nullable=False, server_default=sa.false()), schema=schema)
    if postgres:
        op.create_check_constraint('ck_skateparks_listing_state', 'skateparks', "listing_state IN ('active', 'closed', 'duplicate')", schema=schema)
    else:
        # Avoid rebuilding the SQLite table and losing existing identity triggers.
        for event, suffix in (('INSERT', 'insert'), ('UPDATE OF listing_state', 'update')):
            op.execute(f'''CREATE TRIGGER trg_skateparks_listing_state_{suffix}
                BEFORE {event} ON skateparks FOR EACH ROW
                WHEN NEW.listing_state NOT IN ('active', 'closed', 'duplicate')
                BEGIN SELECT RAISE(ABORT, 'Invalid listing state'); END''')
    op.create_table(
        TABLE,
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.users.id' if postgres else 'users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('user_uuid', sa.Uuid(), nullable=False),
        sa.Column('park_id', sa.Integer(), sa.ForeignKey('skateparks.skateparks.id' if postgres else 'skateparks.id', ondelete='CASCADE'), nullable=False),
        sa.Column('category', sa.String(24), nullable=False),
        sa.Column('note', sa.String(500), nullable=True),
        sa.Column('suggested_name', sa.String(200), nullable=True),
        sa.Column('suggested_latitude', sa.Float(), nullable=True),
        sa.Column('suggested_longitude', sa.Float(), nullable=True),
        sa.Column('park_snapshot', sa.JSON(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("category IN ('closed_or_demolished', 'wrong_location', 'wrong_name', 'duplicate')", name='ck_park_corrections_category'),
        sa.CheckConstraint('(suggested_latitude IS NULL) = (suggested_longitude IS NULL)', name='ck_park_corrections_coordinate_pair'),
        sa.CheckConstraint('suggested_latitude IS NULL OR (suggested_latitude BETWEEN -90 AND 90 AND suggested_longitude BETWEEN -180 AND 180)', name='ck_park_corrections_coordinate_bounds'),
        sa.CheckConstraint("suggested_name IS NULL OR category = 'wrong_name'", name='ck_park_corrections_name_category'),
        sa.CheckConstraint("suggested_latitude IS NULL OR category = 'wrong_location'", name='ck_park_corrections_location_category'),
        sa.CheckConstraint('expires_at > created_at', name='ck_park_corrections_expiry'),
        schema=schema,
        sqlite_autoincrement=True,
    )
    op.create_index('ux_park_corrections_owner_park', TABLE, ['user_uuid', 'park_id'], unique=True, schema=schema)
    for suffix, column in (('user_id', 'user_id'), ('park_id', 'park_id'), ('expiry', 'expires_at')):
        op.create_index(f'ix_park_corrections_{suffix}', TABLE, [column], schema=schema)
    if postgres:
        op.execute('''CREATE FUNCTION skateparks.validate_park_correction_identity() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
            BEGIN
                IF NOT EXISTS (SELECT 1 FROM users.users AS u WHERE u.id = NEW.user_id AND u.stable_id = NEW.user_uuid) THEN
                    RAISE EXCEPTION 'Invalid correction report account identity' USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END; $$''')
        op.execute('''CREATE TRIGGER trg_park_correction_reports_account_uuids_validate
            BEFORE INSERT OR UPDATE OF user_id, user_uuid ON skateparks.park_correction_reports
            FOR EACH ROW EXECUTE FUNCTION skateparks.validate_park_correction_identity()''')
        op.execute('''DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'skaters_runtime') THEN
                GRANT SELECT, INSERT, DELETE ON skateparks.park_correction_reports TO skaters_runtime;
                GRANT USAGE, SELECT ON SEQUENCE skateparks.park_correction_reports_id_seq TO skaters_runtime;
                GRANT UPDATE (name, latitude, longitude, listing_state, manual_metadata) ON skateparks.skateparks TO skaters_runtime;
            END IF;
        END $$''')
    else:
        for event, suffix in (('INSERT', 'insert'), ('UPDATE OF user_id, user_uuid', 'update')):
            op.execute(f'''CREATE TRIGGER trg_park_correction_reports_account_uuids_validate_{suffix}
                BEFORE {event} ON park_correction_reports FOR EACH ROW
                WHEN NOT EXISTS (SELECT 1 FROM users AS u WHERE u.id = NEW.user_id AND u.stable_id = NEW.user_uuid)
                BEGIN SELECT RAISE(ABORT, 'Invalid correction report account identity'); END''')


def downgrade():
    postgres = op.get_context().dialect.name == 'postgresql'
    schema = 'skateparks' if postgres else None
    op.drop_table(TABLE, schema=schema)
    if postgres:
        op.execute('DROP FUNCTION skateparks.validate_park_correction_identity()')
        op.drop_constraint('ck_skateparks_listing_state', 'skateparks', type_='check', schema=schema)
    else:
        for suffix in ('insert', 'update'):
            op.execute(f'DROP TRIGGER trg_skateparks_listing_state_{suffix}')
    op.drop_column('skateparks', 'manual_metadata', schema=schema)
    op.drop_column('skateparks', 'listing_state', schema=schema)
