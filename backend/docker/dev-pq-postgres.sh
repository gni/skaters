#!/bin/sh
set -eu
# Only the separately named dev-pq volume may be initialized by this script.
test "$PGDATA" = /var/lib/postgresql/18/docker
if test "$(id -u)" != 0; then
    echo 'PQ development PostgreSQL initialization requires root before the official entrypoint drops privileges.' >&2
    exit 1
fi
# Repair parent-directory ownership left by earlier failed initialization.
# Limit changes to this dedicated development volume and never remove data.
for directory in /var/lib/postgresql /var/lib/postgresql/18 "$PGDATA"; do
    test ! -L "$directory" || exit 1
done
if test -e "$PGDATA/PG_VERSION"; then test "$(cat "$PGDATA/PG_VERSION")" = 18; fi
umask 022
mkdir -p "$PGDATA"
chown postgres:postgres /var/lib/postgresql /var/lib/postgresql/18 "$PGDATA"
chmod 700 /var/lib/postgresql /var/lib/postgresql/18 "$PGDATA"
umask 077
mkdir -p /run/skaters-db
for name in ca.crt tls.crt tls.key; do
    test -s "/run/skaters-dev-db/$name"
    cp "/run/skaters-dev-db/$name" "/run/skaters-db/$name"
done
chown -R postgres:postgres /run/skaters-db
chmod 700 /run/skaters-db
chmod 600 /run/skaters-db/tls.key
# Restore the normal entrypoint umask before it initializes and switches UID.
umask 022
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
