import sqlalchemy as sa
from alembic import op

revision = 'a14c8f63e2b7'
down_revision = 'f70bd651c9a4'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'share_revisions',
        sa.Column('owner_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('recipient_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('kind', sa.String(16), primary_key=True),
        sa.Column('revision', sa.String(32), nullable=False),
        sa.CheckConstraint("kind IN ('location', 'meetup')", name='ck_share_revisions_kind'),
    )
    op.create_index('ix_share_revisions_recipient_id', 'share_revisions', ['recipient_id'])


def downgrade() -> None:
    op.drop_index('ix_share_revisions_recipient_id', table_name='share_revisions')
    op.drop_table('share_revisions')
