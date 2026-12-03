#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 3 ]] || { echo 'Usage: internal-api-acceptance.sh HOST PORT CLIENT_CERT_DIRECTORY' >&2; exit 2; }
host=$1
port=$2
credentials=$3
[[ "$host" == backend || "$host" == console-backend ]] || { echo 'Invalid private service hostname' >&2; exit 2; }
[[ "$port" =~ ^[0-9]+$ ]] || exit 2
for tool in openssl timeout; do command -v "$tool" >/dev/null || exit 127; done
for file in ca.crt tls.crt tls.key; do test -r "$credentials/$file"; done
common=(-connect "$host:$port" -servername "$host" -verify_hostname "$host" -verify_return_error -CAfile "$credentials/ca.crt" -tls1_3 -brief)
client=(-cert "$credentials/tls.crt" -key "$credentials/tls.key")
request=$'GET /readyz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'

response=$(printf '%s' "$request" | timeout 10 openssl s_client "${common[@]}" "${client[@]}" -groups X25519MLKEM768 -sigalgs mldsa65 -ign_eof 2>&1)
grep -Eiq 'X25519MLKEM768' <<< "$response"
grep -Eiq 'Signature type: (mldsa65|ML-DSA-65)' <<< "$response"
grep -Fq 'Verification: OK' <<< "$response"
grep -Eq 'HTTP/1\.[01] 200' <<< "$response"
printf '%s\n' 'Authenticated hybrid API readiness passed.'

reject() {
    local label=$1
    shift
    local result status=0
    result=$(printf '%s' "$request" | timeout 10 openssl s_client "${common[@]}" "$@" -ign_eof 2>&1) || status=$?
    if [[ "$status" == 0 || "$status" == 124 ]] || grep -Eq 'HTTP/1\.[01] [1-5][0-9][0-9]' <<< "$result" || ! grep -Eiq 'alert (handshake failure|certificate required|bad certificate|unknown ca|unsupported certificate)' <<< "$result"; then
        printf 'Rejection not established: %s\n' "$label" >&2
        exit 1
    fi
    printf 'Rejected: %s\n' "$label"
}
reject 'classical key exchange' "${client[@]}" -groups X25519 -sigalgs mldsa65
reject 'classical signature algorithms' "${client[@]}" -groups X25519MLKEM768 -sigalgs ecdsa_secp256r1_sha256:rsa_pss_rsae_sha256
reject 'missing client certificate' -groups X25519MLKEM768 -sigalgs mldsa65
