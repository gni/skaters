#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$root"
console=0
maps=0
for option in "$@"; do
    case "$option" in --console) console=1;; --maps) maps=1;; *) echo 'Usage: check-private-deployment.sh [--console] [--maps]' >&2; exit 2;; esac
done
for executable in docker openssl; do command -v "$executable" >/dev/null || { echo "Missing: $executable" >&2; exit 127; }; done
: "${SKATERS_POSTGRES18_DATA:?Export the existing encrypted PostgreSQL 18 data directory}"
: "${SKATERS_REDIS_ENCRYPTED_DATA:?Export the existing encrypted Redis data directory}"
bash docker/backend/check-encrypted-storage.sh "$SKATERS_POSTGRES18_DATA" "$SKATERS_REDIS_ENCRYPTED_DATA"
roles=(backend frontend backend-probe db db-runtime db-migrate redis redis-runtime redis-probe)
files=(-f docker/docker-compose.yml -f docker/docker-compose.internal-api.yml -f docker/docker-compose.internal-database.yml -f docker/docker-compose.internal-redis.yml -f docker/docker-compose.encrypted-storage.yml -f docker/docker-compose.encrypted-rides.yml)
if [[ $console == 1 ]]; then
    roles+=(console-backend console-frontend console-probe)
    files+=(-f docker/docker-compose.console.yml -f docker/docker-compose.internal-console.yml -f docker/docker-compose.internal-database-console.yml -f docker/docker-compose.internal-redis-console.yml -f docker/docker-compose.encrypted-rides-console.yml)
fi
if [[ $maps == 1 ]]; then
    roles+=(maps-routing-client maps-frontend)
    files+=(-f docker/docker-compose.maps.yml -f docker/docker-compose.internal-maps.yml)
fi
for role in "${roles[@]}"; do
    directory="internal-pki/$role"
    for file in ca.crt tls.crt tls.key; do test -s "$directory/$file"; done
    test ! -e "$directory/ca.key"
    openssl x509 -in "$directory/tls.crt" -checkend 604800 -noout
    openssl x509 -in "$directory/ca.crt" -checkend 604800 -noout
    case "$role" in backend|console-backend|db|redis) purpose=sslserver; extra=(-verify_hostname "$role");; *) purpose=sslclient; extra=();; esac
    openssl verify -purpose "$purpose" "${extra[@]}" -CAfile "$directory/ca.crt" "$directory/tls.crt"
    openssl x509 -in "$directory/tls.crt" -noout -text | grep -Eiq 'Public Key Algorithm: (ML-DSA-65|mldsa65)'
    openssl x509 -in "$directory/ca.crt" -noout -text | grep -Eiq 'Public Key Algorithm: (ML-DSA-65|mldsa65)'
    cert_key=$(openssl x509 -in "$directory/tls.crt" -pubkey -noout | openssl dgst -sha512)
    private_key=$(openssl pkey -in "$directory/tls.key" -pubout | openssl dgst -sha512)
    [[ "$cert_key" == "$private_key" ]] || { echo "Certificate/key mismatch: $role" >&2; exit 1; }
done
test "${SKATERS_RIDE_ENCRYPTION:-required}" = required
[[ -f internal-pki/ride-data-key/key && ! -L internal-pki/ride-data-key/key ]]
LC_ALL=C grep -Eq '^[0-9a-f]{64}$' internal-pki/ride-data-key/key
test "$(wc -c < internal-pki/ride-data-key/key)" -eq 65
docker compose --project-directory "$root" --env-file "${SKATERS_PRIVATE_ENV_FILE:-.env.compose.prod}" "${files[@]}" --profile maintenance --profile jobs config --quiet
printf '%s\n' 'Private deployment static preflight passed. Live service acceptance is still required.'
