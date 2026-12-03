#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() {
    printf '%s\n' 'Usage: bash backend/docker/postgres-staging-export.sh IDENTITY_FILE INPUT.dump.age RECIPIENT_FILE OUTPUT.dump.age' >&2
    exit 2
}

[[ $# -eq 4 ]] || usage
identity=$1
source_archive=$2
recipients=$3
output=$4

for file in "$identity" "$source_archive" "$recipients"; do
    [[ -f "$file" && -r "$file" ]] || { printf 'Unreadable input file: %s\n' "$file" >&2; exit 2; }
done
[[ "$source_archive" == *.dump.age && "$output" == *.dump.age ]] || usage
[[ ! -e "$output" && ! -L "$output" ]] || { printf '%s\n' 'Refusing to overwrite an existing export.' >&2; exit 2; }
for tool in docker age; do
    command -v "$tool" >/dev/null || { printf '%s is required.\n' "$tool" >&2; exit 127; }
done

container=''
temporary=''
cleanup() {
    if [[ -n "$temporary" ]]; then
        rm -f -- "$temporary"
    fi
    if [[ -n "$container" ]]; then
        docker rm -fv "$container" >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

container=$(docker run --detach --network none --security-opt no-new-privileges:true \
    --env POSTGRES_HOST_AUTH_METHOD=trust --env POSTGRES_DB=skaters_staging \
    postgres:17.12-alpine3.24)
ready=0
for ((attempt = 0; attempt < 30; attempt++)); do
    if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres -d skaters_staging; then
        ready=1
        break
    fi
    sleep 1
done
[[ "$ready" == 1 ]] || { printf '%s\n' 'Isolated PostgreSQL did not become ready.' >&2; exit 1; }

age --decrypt --identity "$identity" < "$source_archive" \
    | docker exec -i "$container" pg_restore --no-password --exit-on-error \
        --single-transaction --no-owner --no-acl --username=postgres --dbname=skaters_staging

docker exec -i "$container" psql -X --no-password --set ON_ERROR_STOP=1 \
    --username=postgres --dbname=skaters_staging <<'SQL'
BEGIN;
DO $sanitize$
DECLARE
    tables_to_clear text;
    table_to_verify record;
    remaining_rows bigint;
BEGIN
    IF to_regclass('public.alembic_version') IS NULL OR (to_regclass('users.users') IS NULL AND to_regclass('public.users') IS NULL) THEN
        RAISE EXCEPTION 'Expected application schema not present';
    END IF;
    IF (SELECT count(*) FROM public.alembic_version) != 1 THEN
        RAISE EXCEPTION 'Expected exactly one Alembic revision';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_matviews
        WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
    ) OR EXISTS (
        SELECT 1 FROM pg_views
        WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
          AND schemaname NOT LIKE 'pg_%'
    ) OR EXISTS (
        SELECT 1 FROM information_schema.foreign_tables
    ) THEN
        RAISE EXCEPTION 'Views, materialized views or foreign tables require explicit sanitization review';
    END IF;
    SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY schemaname, tablename)
      INTO tables_to_clear
      FROM pg_tables
     WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
       AND schemaname NOT LIKE 'pg_%'
       AND NOT (schemaname = 'public' AND tablename = 'alembic_version');
    IF tables_to_clear IS NULL THEN
        RAISE EXCEPTION 'No application tables to sanitize';
    END IF;
    EXECUTE 'TRUNCATE TABLE ' || tables_to_clear || ' RESTART IDENTITY CASCADE';
    FOR table_to_verify IN
        SELECT schemaname, tablename
          FROM pg_tables
         WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
           AND schemaname NOT LIKE 'pg_%'
           AND NOT (schemaname = 'public' AND tablename = 'alembic_version')
    LOOP
        EXECUTE format('SELECT count(*) FROM %I.%I', table_to_verify.schemaname, table_to_verify.tablename)
           INTO remaining_rows;
        IF remaining_rows != 0 THEN
            RAISE EXCEPTION 'Staging export contains residual rows in %.%', table_to_verify.schemaname, table_to_verify.tablename;
        END IF;
    END LOOP;
    IF (SELECT count(*) FROM public.alembic_version) != 1 THEN
        RAISE EXCEPTION 'Alembic revision marker was modified during sanitization';
    END IF;
END
$sanitize$;
COMMIT;
SQL

temporary=$(mktemp -- "$(dirname -- "$output")/.skaters-staging.XXXXXX")
docker exec "$container" pg_dump --no-password --username=postgres --dbname=skaters_staging \
    --format=custom --no-owner --no-acl --no-blobs \
    | age --encrypt --recipients-file "$recipients" > "$temporary"
[[ -s "$temporary" ]] || { printf '%s\n' 'Sanitized export is empty.' >&2; exit 1; }
ln -T -- "$temporary" "$output"
printf 'Encrypted sanitized staging archive written: %s\n' "$output"
