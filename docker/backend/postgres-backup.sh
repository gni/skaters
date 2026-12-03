#!/usr/bin/env bash
set -euo pipefail
umask 077

backup_file=''
restore_container=''

cleanup() {
    if [[ -n "$backup_file" ]]; then
        rm -f -- "$backup_file"
    fi
    if [[ -n "$restore_container" ]]; then
        docker rm -fv "$restore_container" >/dev/null
    fi
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

usage() {
    printf '%s\n' \
        'Usage: bash docker/backend/postgres-backup.sh backup PQ_RECIPIENT_FILE OUTPUT.dump.age' \
        '       bash docker/backend/postgres-backup.sh restore-check IDENTITY_FILE INPUT.dump.age' \
        'New backups require age 1.3 or newer and native age1pq1 hybrid recipients.' >&2
    exit 2
}

[[ $# -eq 3 ]] || usage
case "$1" in backup|restore-check) ;; *) usage ;; esac
[[ -f "$2" && -r "$2" ]] || { printf '%s\n' 'Key file must be a readable regular file.' >&2; exit 2; }
[[ "$3" == *.dump.age ]] || usage
for tool in docker age; do
    command -v "$tool" >/dev/null || { printf '%s is required.\n' "$tool" >&2; exit 127; }
done

case "$1" in
    backup)
        if ! awk '/^[[:space:]]*($|#)/ { next } /^age1pq1[0-9a-z]+$/ { count++; next } { invalid=1 } END { exit (invalid || count == 0) }' "$2"; then
            printf '%s\n' 'Every backup recipient must be a native age1pq1 hybrid public key.' >&2
            exit 2
        fi
        [[ ! -e "$3" && ! -L "$3" ]] || { printf '%s\n' 'Refusing to replace an existing backup.' >&2; exit 2; }
        root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
        backup_file=$(mktemp -- "$(dirname -- "$3")/.skaters-backup.XXXXXX")
        docker compose --project-directory "$root" --env-file "${SKATERS_BACKUP_ENV_FILE:-$root/.env.compose.prod}" \
            -f "$root/docker/docker-compose.yml" exec -T -u postgres db \
            pg_dump --no-password --username=postgres --dbname=skaters --format=custom --no-owner --no-acl \
            | age --encrypt --recipients-file "$2" > "$backup_file"
        test -s "$backup_file"
        ln -T -- "$backup_file" "$3"
        printf 'Hybrid post-quantum encrypted backup written: %s\n' "$3"
        ;;
    restore-check)
        [[ -f "$3" && -r "$3" ]] || { printf '%s\n' 'Backup must be a readable regular file.' >&2; exit 2; }
        restore_container=$(docker run --detach --network none \
            --env POSTGRES_HOST_AUTH_METHOD=trust --env POSTGRES_DB=skaters_restore \
            "${SKATERS_BACKUP_RESTORE_IMAGE:-postgres:17.12-alpine3.24}")
        ready=0
        for ((attempt = 0; attempt < 30; attempt++)); do
            if docker exec "$restore_container" pg_isready -q -h 127.0.0.1 -U postgres -d skaters_restore; then
                ready=1
                break
            fi
            sleep 1
        done
        [[ "$ready" == 1 ]] || { printf '%s\n' 'Disposable PostgreSQL did not become ready.' >&2; exit 1; }
        age --decrypt --identity "$2" < "$3" \
            | docker exec -i "$restore_container" pg_restore --no-password --exit-on-error \
                --single-transaction --no-owner --no-acl --username=postgres --dbname=skaters_restore
        docker exec "$restore_container" psql -X --no-password --quiet --set ON_ERROR_STOP=1 \
            --username=postgres --dbname=skaters_restore \
            --command "SELECT version_num FROM public.alembic_version; DO \$\$ BEGIN IF to_regclass('users.users') IS NOT NULL THEN PERFORM 1 FROM users.users LIMIT 0; ELSE PERFORM 1 FROM public.users LIMIT 0; END IF; END \$\$;" >/dev/null
        printf '%s\n' 'Encrypted archive restored and application tables verified in isolated PostgreSQL.'
        ;;
esac
