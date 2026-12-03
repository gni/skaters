"""Add optional park country and enforce case-insensitive handles."""

import sqlalchemy as sa
from alembic import op

revision = 'b3a145c09e72'
down_revision = '63cbbcc8e9a4'
branch_labels = None
depends_on = None


def upgrade() -> None:
    profiles = sa.table('profiles', sa.column('username', sa.String()))
    handle = sa.func.lower(profiles.c.username)
    if op.get_context().as_sql:
        raise RuntimeError('Run this migration online to check existing handles for collisions')
    collision = op.get_bind().scalar(sa.select(handle).where(profiles.c.username.is_not(None))
                                      .group_by(handle).having(sa.func.count() > 1).limit(1))
    if collision is not None:
        raise RuntimeError('Resolve case-insensitive username collisions before upgrading')
    op.create_index('uq_profiles_username_lower', 'profiles', [handle], unique=True)
    op.add_column('skateparks', sa.Column('country_code', sa.String(2), nullable=True))
    op.create_index('ix_skateparks_country_code', 'skateparks', ['country_code'])


def downgrade() -> None:
    op.drop_index('ix_skateparks_country_code', table_name='skateparks')
    op.drop_column('skateparks', 'country_code')
    op.drop_index('uq_profiles_username_lower', table_name='profiles')
