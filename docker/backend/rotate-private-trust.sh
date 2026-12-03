#!/usr/bin/env bash
# Offline preparation of an entirely new trust domain. No live mounts are changed.
set -euo pipefail
umask 077
[[ $# == 2 ]] || { echo 'Usage: rotate-private-trust.sh DOMAIN NEW_DIRECTORY' >&2; exit 2; }
domain=$1
output=$2
case "$domain" in
    public-api) roles=(backend frontend backend-probe);;
    console-api) roles=(console-backend console-frontend console-probe);;
    database) roles=(db db-runtime db-migrate);;
    redis) roles=(redis redis-runtime redis-probe);;
    maps) roles=(maps-routing maps-tiles maps-geocoder maps-routing-client maps-frontend);;
    *) echo 'Unknown private trust domain' >&2; exit 2;;
esac
[[ ! -e "$output" && ! -L "$output" ]] || { echo 'Output already exists' >&2; exit 1; }
script=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/internal-pki.sh
staging=$(mktemp -d -- "$(dirname -- "$output")/.skaters-trust-rotation.XXXXXXXX")
trap 'if [[ -n "$staging" ]]; then rm -rf -- "$staging"; fi' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bash "$script" init "$domain" "$staging/offline-ca"
mkdir -m 700 "$staging/leaves"
for role in "${roles[@]}"; do
    bash "$script" issue "$staging/offline-ca" "$role" "$staging/leaves/$role"
done
mv -T -n -- "$staging" "$output"
[[ ! -e "$staging" ]] || { echo 'Output appeared concurrently' >&2; exit 1; }
staging=''
printf '%s\n' 'New trust domain prepared. Keep offline-ca offline. Stop the affected services before replacing every identity and CA; do not retain the old CA when revoking compromised identities.'
