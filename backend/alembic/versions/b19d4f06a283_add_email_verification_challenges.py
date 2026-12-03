"""Store one pending email-verification challenge per account."""

from alembic import op
import sqlalchemy as sa


revision = 'b19d4f06a283'
down_revision = '87c21ad46e03'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'email_verification_challenges',
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('email', sa.String(), nullable=False),
        sa.Column('token_digest', sa.String(length=64), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table('email_verification_challenges')
