"""Add a per-user retry key for free ride saves."""

import sqlalchemy as sa
from alembic import op

revision = "df72e5a419b0"
down_revision = "c047a2b53ec1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("free_rides") as table:
        table.add_column(sa.Column("client_ride_id", sa.String(36), nullable=True))
        table.create_unique_constraint("uq_free_rides_user_client_ride_id", ["user_id", "client_ride_id"])


def downgrade() -> None:
    with op.batch_alter_table("free_rides") as table:
        table.drop_constraint("uq_free_rides_user_client_ride_id", type_="unique")
        table.drop_column("client_ride_id")
