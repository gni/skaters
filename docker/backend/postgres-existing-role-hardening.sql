\set ON_ERROR_STOP on

BEGIN;
DO $verify_roles$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'skaters_app') THEN
        RAISE EXCEPTION 'Required role skaters_app does not exist';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'skaters_runtime') THEN
        RAISE EXCEPTION 'Required role skaters_runtime does not exist';
    END IF;
END
$verify_roles$;

ALTER ROLE skaters_app SET search_path = pg_catalog, public, pg_temp;
ALTER ROLE skaters_runtime SET search_path = pg_catalog, public, pg_temp;

DO $identity_lifecycle$
DECLARE identity_table regclass;
BEGIN
    FOR identity_table IN
        SELECT relation FROM unnest(ARRAY[
            to_regclass('users.users'),
            to_regclass('skateparks.check_ins')
        ]) AS relations(relation)
        WHERE relation IS NOT NULL
    LOOP
        EXECUTE format('REVOKE DELETE, TRUNCATE ON TABLE %s FROM skaters_runtime', identity_table);
        IF has_table_privilege('skaters_runtime', identity_table, 'DELETE, TRUNCATE') THEN
            RAISE EXCEPTION 'Runtime identity deletion remains permitted on %', identity_table;
        END IF;
    END LOOP;
END
$identity_lifecycle$;
COMMIT;
