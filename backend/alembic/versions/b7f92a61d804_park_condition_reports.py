"""Add temporary community skatepark condition reports."""

import sqlalchemy as sa
from alembic import op

revision = 'b7f92a61d804'
down_revision = 'a6e81f42c903'
branch_labels = None
depends_on = None


def upgrade():
    postgres = op.get_context().dialect.name == 'postgresql'
    schema = 'skateparks' if postgres else None
    op.create_table(
        'park_condition_reports',
        sa.Column('user_uuid', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('park_id', sa.Integer(), nullable=False),
        sa.Column('category', sa.String(16), nullable=False),
        sa.Column('observation', sa.String(24), nullable=False),
        sa.Column('observed_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('user_uuid', 'park_id', 'category'),
        sa.ForeignKeyConstraint(['user_id'], ['users.users.id' if postgres else 'users.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['park_id'], ['skateparks.skateparks.id' if postgres else 'skateparks.id'], ondelete='CASCADE'),
        sa.CheckConstraint(
            "(category = 'surface' AND observation IN ('dry', 'damp', 'wet')) OR "
            "(category = 'attendance' AND observation IN ('quiet', 'moderate', 'busy')) OR "
            "(category = 'equipment' AND observation IN ('no-visible-damage', 'damaged')) OR "
            "(category = 'access' AND observation IN ('open', 'closed'))",
            name='ck_park_conditions_observation',
        ),
        sa.CheckConstraint('expires_at > observed_at', name='ck_park_conditions_expiry'),
        schema=schema,
    )
    op.create_index('ix_park_conditions_park_expiry', 'park_condition_reports', ['park_id', 'expires_at'], schema=schema)
    op.create_index('ix_park_conditions_user_id', 'park_condition_reports', ['user_id'], schema=schema)
    op.create_index('ix_park_conditions_expiry', 'park_condition_reports', ['expires_at'], schema=schema)


def downgrade():
    schema = 'skateparks' if op.get_context().dialect.name == 'postgresql' else None
    op.drop_table('park_condition_reports', schema=schema)
