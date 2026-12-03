\getenv app_password POSTGRES_APP_PASSWORD
BEGIN;
CREATE ROLE skaters_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_password';
ALTER ROLE skaters_app SET search_path = pg_catalog, public, pg_temp;
ALTER DATABASE skaters OWNER TO skaters_app;
COMMIT;
