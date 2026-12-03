"""Store encrypted reset delivery with its challenge."""

from alembic import op
import sqlalchemy as sa

revision = 'e714b2f60a39'
down_revision = 'c43ad21f8e67'
branch_labels = None
depends_on = None


def upgrade():
    table = 'password_reset_challenges'
    op.add_column(table, sa.Column('delivery_payload', sa.String(), nullable=True))
    op.add_column(table, sa.Column('delivery_due_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column(table, sa.Column('delivery_attempts', sa.Integer(), nullable=True))
    op.create_index('ix_password_reset_challenges_delivery_due_at', table, ['delivery_due_at'])


def downgrade():
    table = 'password_reset_challenges'
    op.drop_index('ix_password_reset_challenges_delivery_due_at', table_name=table)
    for column in ('delivery_attempts', 'delivery_due_at', 'delivery_payload'):
        op.drop_column(table, column)
