"""Add private, temporary meetup pins."""
from alembic import op
import sqlalchemy as sa

revision = 'c047a2b53ec1'
down_revision = 'a7d12f6e4c83'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'meetup_spots',
        sa.Column('owner_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('friend_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('latitude', sa.Float(), nullable=False),
        sa.Column('longitude', sa.Float(), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index('ix_meetup_spots_expires_at', 'meetup_spots', ['expires_at'])


def downgrade() -> None:
    op.drop_index('ix_meetup_spots_expires_at', table_name='meetup_spots')
    op.drop_table('meetup_spots')
