import sqlalchemy as sa
from alembic import op

revision = 'd3a50be8c214'
down_revision = '19c2e56b7a41'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('email_verification_challenges', sa.Column('delivery_payload', sa.Text(), nullable=True))
    op.add_column('email_verification_challenges', sa.Column('delivery_due_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('email_verification_challenges', sa.Column('delivery_attempts', sa.Integer(), nullable=True))


def downgrade():
    for column in ('delivery_attempts', 'delivery_due_at', 'delivery_payload'):
        op.drop_column('email_verification_challenges', column)
