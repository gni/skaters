"""Record explicit terms acceptance for new public registrations."""

import sqlalchemy as sa
from alembic import op

revision = 'c4e19a72f806'
down_revision = 'b7f92a61d804'
branch_labels = None
depends_on = None


def upgrade():
    schema = 'users' if op.get_context().dialect.name == 'postgresql' else None
    # Existing and operator-provisioned accounts have no recorded acceptance.
    op.add_column('users', sa.Column('terms_version', sa.String(32), nullable=True), schema=schema)
    op.add_column('users', sa.Column('terms_accepted_at', sa.DateTime(timezone=True), nullable=True), schema=schema)


def downgrade():
    schema = 'users' if op.get_context().dialect.name == 'postgresql' else None
    op.drop_column('users', 'terms_accepted_at', schema=schema)
    op.drop_column('users', 'terms_version', schema=schema)
