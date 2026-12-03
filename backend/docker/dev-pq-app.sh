#!/bin/sh
set -eu
umask 077
mkdir -p /tmp/skaters-db-client
for name in ca.crt tls.crt tls.key; do
    test -s "/run/skaters-dev-db-client/$name"
    cp "/run/skaters-dev-db-client/$name" "/tmp/skaters-db-client/$name"
    chmod 600 "/tmp/skaters-db-client/$name"
done
exec "$@"
