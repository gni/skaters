"""Add private, directional account blocks."""

from alembic import op
import sqlalchemy as sa


revision = '6be50f1c42d9'
down_revision = 'df72e5a419b0'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'user_blocks',
        sa.Column('blocker_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('blocked_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.CheckConstraint('blocker_id <> blocked_id', name='ck_user_blocks_no_self'),
    )
    op.create_index('ix_user_blocks_blocked_id', 'user_blocks', ['blocked_id'])


def downgrade() -> None:
    op.drop_index('ix_user_blocks_blocked_id', table_name='user_blocks')
    op.drop_table('user_blocks')
