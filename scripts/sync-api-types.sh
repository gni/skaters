#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
python=${PYTHON:-python3}
generator="$root/frontend/tools/openapi/node_modules/.bin/openapi-typescript"
output="$root/frontend/src/shared/api/generated.ts"

if [ ! -x "$generator" ]; then
    printf '%s\n' 'Install the OpenAPI generator with: npm ci --prefix frontend/tools/openapi --include=dev --ignore-scripts' >&2
    exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

"$python" -B "$root/backend/export_openapi.py" > "$scratch/openapi.json"
"$generator" "$scratch/openapi.json" -o "$scratch/generated.ts"

case "${1:-}" in
    '') cp "$scratch/generated.ts" "$output" ;;
    --check) diff -u "$output" "$scratch/generated.ts" ;;
    *) printf '%s\n' 'Usage: sync-api-types.sh [--check]' >&2; exit 2 ;;
esac
