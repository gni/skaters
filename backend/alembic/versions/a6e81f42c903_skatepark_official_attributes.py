"""Add optional Data ES skatepark attributes and stable source identifiers."""

import sqlalchemy as sa
from alembic import op

revision = 'a6e81f42c903'
down_revision = 'f2a84c619e73'
branch_labels = None
depends_on = None


def upgrade():
    schema = 'skateparks' if op.get_context().dialect.name == 'postgresql' else None
    op.add_column('skateparks', sa.Column('data_es_id', sa.String(100), nullable=True), schema=schema)
    op.add_column('skateparks', sa.Column('official_attributes', sa.JSON(none_as_null=True), nullable=True), schema=schema)
    op.create_index('ux_skateparks_data_es_id', 'skateparks', ['data_es_id'], unique=True, schema=schema)


def downgrade():
    schema = 'skateparks' if op.get_context().dialect.name == 'postgresql' else None
    op.drop_index('ux_skateparks_data_es_id', table_name='skateparks', schema=schema)
    op.drop_column('skateparks', 'official_attributes', schema=schema)
    op.drop_column('skateparks', 'data_es_id', schema=schema)
