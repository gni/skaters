"""Preserve the short check-in cooldown when a visit is removed."""

import sqlalchemy as sa
from alembic import op

revision = 'f7b31d82a609'
down_revision = 'e6a72c9d410b'
branch_labels = None
depends_on = None


def upgrade():
    schema = 'users' if op.get_context().dialect.name == 'postgresql' else None
    op.add_column('profiles', sa.Column('check_in_cooldown_until', sa.DateTime(timezone=True), nullable=True), schema=schema)


def downgrade():
    schema = 'users' if op.get_context().dialect.name == 'postgresql' else None
    op.drop_column('profiles', 'check_in_cooldown_until', schema=schema)
