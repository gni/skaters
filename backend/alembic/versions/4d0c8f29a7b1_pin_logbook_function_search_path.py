"""Pin the PostgreSQL logbook trigger function search path."""

from alembic import op

revision = "4d0c8f29a7b1"
down_revision = "e091d5c7a20f"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_context().dialect.name != "postgresql":
        return
    op.execute(
        "ALTER FUNCTION public.record_logbook_visit() "
        "SET search_path = pg_catalog, public, pg_temp"
    )


def downgrade() -> None:
    if op.get_context().dialect.name != "postgresql":
        return
    op.execute(
        "ALTER FUNCTION public.record_logbook_visit() RESET search_path"
    )
