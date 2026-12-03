"""Prevent a delayed upload from recreating a deliberately deleted ride."""

import sqlalchemy as sa
from alembic import op

revision = 'e6a72c9d410b'
down_revision = 'd8f31a62c907'
branch_labels = None
depends_on = None


def upgrade():
    postgres = op.get_context().dialect.name == 'postgresql'
    schema = 'rides' if postgres else None
    account_key = 'users.users.stable_id' if postgres else 'users.stable_id'
    op.create_table(
        'deleted_ride_keys',
        sa.Column('user_uuid', sa.Uuid(), sa.ForeignKey(account_key, ondelete='CASCADE'), primary_key=True),
        sa.Column('client_ride_id', sa.String(36), primary_key=True),
        schema=schema,
    )
    if postgres:
        op.execute('''DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'skaters_runtime') THEN
                GRANT SELECT, INSERT, DELETE ON rides.deleted_ride_keys TO skaters_runtime;
            END IF;
        END $$''')


def downgrade():
    schema = 'rides' if op.get_context().dialect.name == 'postgresql' else None
    op.drop_table('deleted_ride_keys', schema=schema)
