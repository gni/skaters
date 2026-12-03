#!/bin/sh
set -eu
openssl=${OPENSSL:-openssl}
certificate=.skaters-dev-pq/public/fullchain.pem
response=$("$openssl" s_client -connect 127.0.0.1:3443 -servername localhost -verify_hostname localhost -verify_return_error -CAfile "$certificate" -tls1_3 -groups X25519MLKEM768 -brief </dev/null 2>&1)
printf '%s\n' "$response" | grep -i X25519MLKEM768
printf '%s\n' "$response" | grep -F 'Verification: OK'
if "$openssl" s_client -connect 127.0.0.1:3443 -servername localhost -verify_hostname localhost -verify_return_error -CAfile "$certificate" -tls1_3 -groups X25519 -brief </dev/null >/dev/null 2>&1; then
    echo 'Classical-only handshake unexpectedly succeeded' >&2
    exit 1
fi
printf '%s\n' 'Public hybrid handshake passed; classical-only key exchange rejected.'
