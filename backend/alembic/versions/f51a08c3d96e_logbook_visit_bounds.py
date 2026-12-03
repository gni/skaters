from alembic import op

revision = 'f51a08c3d96e'
down_revision = 'e71c9a2b45d0'
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().dialect.name == 'postgresql':
        op.create_check_constraint('ck_logbook_visits_bounds', 'logbook_visits', 'visit_count > 0 AND (first_visit IS NULL OR last_visit IS NULL OR first_visit <= last_visit)')


def downgrade():
    if op.get_context().dialect.name == 'postgresql':
        op.drop_constraint('ck_logbook_visits_bounds', 'logbook_visits', type_='check')
