"""Move existing PostgreSQL tables into their owning domain schemas."""

from alembic import op

revision = "8f14c26b9e30"
down_revision = "4d0c8f29a7b1"
branch_labels = None
depends_on = None

TABLES = {
    "admin": ("security_audit_events",),
    "auth": ("auth_sessions", "admin_mfa", "spent_refresh_tokens", "email_verification_challenges", "password_reset_challenges"),
    "friends": ("friendships", "user_blocks"),
    "guardians": ("guardian_links",),
    "location": ("location_shares", "share_revisions"),
    "meetups": ("meetup_spots",),
    "rides": ("free_rides",),
    "skateparks": ("skateparks", "favorite_parks", "logbook_visits", "check_ins"),
    "users": ("users", "profiles"),
}
ENUMS = {"friends": "friendshipstatus", "skateparks": "skateparkstatus"}


def _logbook_function(schema: str) -> None:
    op.execute(f"""
        CREATE OR REPLACE FUNCTION {schema}.record_logbook_visit()
        RETURNS trigger LANGUAGE plpgsql
        SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
            INSERT INTO {schema}.logbook_visits AS visits
                (user_id, skatepark_id, visit_count, first_visit, last_visit)
            VALUES (NEW.user_id, NEW.skatepark_id, 1, NEW.timestamp, NEW.timestamp)
            ON CONFLICT (user_id, skatepark_id) DO UPDATE SET
                visit_count = visits.visit_count + 1,
                first_visit = CASE WHEN visits.first_visit IS NULL OR excluded.first_visit < visits.first_visit
                    THEN excluded.first_visit ELSE visits.first_visit END,
                last_visit = CASE WHEN visits.last_visit IS NULL OR excluded.last_visit > visits.last_visit
                    THEN excluded.last_visit ELSE visits.last_visit END;
            RETURN NEW;
        END;
        $$
    """)


def upgrade() -> None:
    if op.get_context().dialect.name != "postgresql":
        return
    for schema, tables in TABLES.items():
        op.execute(f"CREATE SCHEMA {schema}")
        for table in tables:
            op.execute(f"ALTER TABLE public.{table} SET SCHEMA {schema}")
        if schema in ENUMS:
            op.execute(f"ALTER TYPE public.{ENUMS[schema]} SET SCHEMA {schema}")
        # Existing table ACLs move with their tables. Existing runtime roles
        # additionally need schema usage; fresh installs provision later.
        op.execute(f"""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'skaters_runtime') THEN
                    GRANT USAGE ON SCHEMA {schema} TO skaters_runtime;
                END IF;
            END $$
        """)
    op.execute("ALTER FUNCTION public.record_logbook_visit() SET SCHEMA skateparks")
    _logbook_function("skateparks")


def downgrade() -> None:
    if op.get_context().dialect.name != "postgresql":
        return
    op.execute("ALTER FUNCTION skateparks.record_logbook_visit() SET SCHEMA public")
    for schema, tables in reversed(tuple(TABLES.items())):
        for table in reversed(tables):
            op.execute(f"ALTER TABLE {schema}.{table} SET SCHEMA public")
        if schema in ENUMS:
            op.execute(f"ALTER TYPE {schema}.{ENUMS[schema]} SET SCHEMA public")
        op.execute(f"DROP SCHEMA {schema}")
    _logbook_function("public")
    op.execute("ALTER FUNCTION public.record_logbook_visit() SET search_path = pg_catalog, public, pg_temp")
