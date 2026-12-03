"""Store one pending password-reset challenge per account."""

from alembic import op
import sqlalchemy as sa


revision = 'c2f7a91e4b60'
down_revision = 'b19d4f06a283'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'password_reset_challenges',
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('email', sa.String(), nullable=False),
        sa.Column('token_digest', sa.String(length=64), nullable=False, unique=True),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table('password_reset_challenges')
