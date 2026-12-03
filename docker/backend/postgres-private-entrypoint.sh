#!/bin/sh
set -eu
# Never initialize an empty cluster or open a PostgreSQL 17 data directory.
# This overlay must use an independently migrated PostgreSQL 18 cluster.
test -r "$PGDATA/PG_VERSION"
test "$(cat "$PGDATA/PG_VERSION")" = 18
for file in ca.crt tls.crt tls.key; do
    test -s "/run/skaters-db/$file" || exit 1
done
exec docker-entrypoint.sh postgres \
    -c ssl=on \
    -c ssl_cert_file=/run/skaters-db/tls.crt \
    -c ssl_key_file=/run/skaters-db/tls.key \
    -c ssl_ca_file=/run/skaters-db/ca.crt \
    -c ssl_min_protocol_version=TLSv1.3 \
    -c ssl_max_protocol_version=TLSv1.3 \
    -c ssl_groups=X25519MLKEM768 \
    -c ssl_tls13_ciphers=TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256 \
    -c hba_file=/run/skaters-policy/postgres-private-hba.conf
