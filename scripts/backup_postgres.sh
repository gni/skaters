#!/usr/bin/env bash
# Run on the Docker host. Back up the Skaters database, not cluster roles.
set -euo pipefail
umask 077

if (( $# < 1 )); then
  printf 'Usage: AGE_RECIPIENT=age1pq1... bash %s /absolute/backup.age [compose options...]\n' "$0" >&2
  exit 2
fi
output=$1
shift
if [[ $output != /*.age || ! ${AGE_RECIPIENT:-} =~ ^age1pq1[0-9a-z]+$ ]]; then
  printf '%s\n' 'Provide an absolute .age output path and a native age1pq1 hybrid recipient. Requires age 1.3 or newer.' >&2
  exit 2
fi
for cmd in docker age; do
  command -v "$cmd" >/dev/null || { printf 'Missing required command: %s\n' "$cmd" >&2; exit 2; }
done
if [[ -e $output || -L $output ]]; then
  printf '%s\n' 'Backup destination already exists; refusing to overwrite it.' >&2
  exit 2
fi

parent=${output%/*}
tmp=$(mktemp "${parent:-/}/.skaters-backup.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
if ! COMPOSE_FILE="${COMPOSE_FILE:-$root/docker/docker-compose.yml}" docker compose --project-directory "$root" "$@" exec -T -u postgres db pg_dump --format=custom --username=postgres --dbname=skaters \
  | age --encrypt --recipient "$AGE_RECIPIENT" --output "$tmp"; then
  printf '%s\n' 'Backup failed; no final backup was published.' >&2
  exit 1
fi
if [[ ! -s $tmp ]]; then
  printf '%s\n' 'Encrypted output was empty; no final backup was published.' >&2
  exit 1
fi
# Publish on the same filesystem without clobbering a concurrently created file.
ln -T -- "$tmp" "$output"
printf 'Hybrid post-quantum encrypted PostgreSQL backup written to %s\n' "$output"
