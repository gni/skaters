\set ON_ERROR_STOP on
\getenv runtime_password POSTGRES_RUNTIME_PASSWORD

BEGIN;
DO $create_runtime$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'skaters_app') THEN
        RAISE EXCEPTION 'Migration owner role skaters_app does not exist';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'skaters_runtime') THEN
        EXECUTE 'CREATE ROLE skaters_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
    END IF;
END
$create_runtime$;

ALTER ROLE skaters_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'runtime_password';
ALTER ROLE skaters_app SET search_path = pg_catalog, public, pg_temp;
ALTER ROLE skaters_runtime SET search_path = pg_catalog, public, pg_temp;

GRANT CONNECT ON DATABASE skaters TO skaters_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO skaters_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO skaters_runtime;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO skaters_runtime;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.alembic_version FROM skaters_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE skaters_app IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO skaters_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE skaters_app IN SCHEMA public
    GRANT USAGE ON SEQUENCES TO skaters_runtime;
DO $$
DECLARE domain_schema text;
BEGIN
    FOREACH domain_schema IN ARRAY ARRAY['admin','auth','friends','guardians','location','meetups','rides','skateparks','users'] LOOP
        EXECUTE format('GRANT USAGE ON SCHEMA %I TO skaters_runtime', domain_schema);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO skaters_runtime', domain_schema);
        EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO skaters_runtime', domain_schema);
    END LOOP;
END $$;
-- Match production identity lifecycle restrictions.
REVOKE DELETE, TRUNCATE ON TABLE users.users, skateparks.check_ins FROM skaters_runtime;
REVOKE ALL ON TABLE admin.security_audit_events FROM skaters_runtime;
GRANT INSERT ON TABLE admin.security_audit_events TO skaters_runtime;
GRANT SELECT (id, occurred_at, action) ON TABLE admin.security_audit_events TO skaters_runtime;
COMMIT;
