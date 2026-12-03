#!/bin/sh
set -eu
umask 077
case "$SKATERS_REDIS_PASSWORD" in ''|*[!0-9a-f]*) exit 1;; esac
test "${#SKATERS_REDIS_PASSWORD}" -eq 64
for file in ca.crt tls.crt tls.key; do
    test -s "/run/skaters-redis/$file" || exit 1
done
exec docker-entrypoint.sh redis-server - <<EOF
bind 0.0.0.0
protected-mode yes
port 0
tls-port 6379
tls-cert-file /run/skaters-redis/tls.crt
tls-key-file /run/skaters-redis/tls.key
tls-ca-cert-file /run/skaters-redis/ca.crt
tls-auth-clients yes
tls-protocols TLSv1.3
tls-groups X25519MLKEM768
tls-ciphersuites TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256
tls-session-caching no
requirepass $SKATERS_REDIS_PASSWORD
dir /data
appendonly yes
appendfsync everysec
maxmemory 64mb
maxmemory-policy noeviction
EOF
