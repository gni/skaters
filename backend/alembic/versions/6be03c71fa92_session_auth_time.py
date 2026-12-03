import sqlalchemy as sa
from alembic import op

revision = '6be03c71fa92'
down_revision = 'f51a08c3d96e'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('auth_sessions', sa.Column('auth_time', sa.DateTime(timezone=True), nullable=True))


def downgrade():
    op.drop_column('auth_sessions', 'auth_time')
