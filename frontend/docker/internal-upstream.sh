#!/bin/sh
set -eu
umask 077

case "${1:-}" in
    backend) upstream=backend; expected=3 ;;
    console-backend) upstream=console-backend; expected=2 ;;
    *) echo 'Invalid private API upstream' >&2; exit 1 ;;
esac

config=/etc/nginx/conf.d/default.conf
policy=/etc/nginx/skaters-internal-upstream.conf
for file in ca.crt tls.crt tls.key; do
    test -s "/run/skaters-internal/client/$file" || { echo 'Missing private API credentials' >&2; exit 1; }
done
test -s "$policy"

# Preserve existing static proxy URI replacement and route-specific security policy.
# The container configuration is private to this process and can be recreated.
if ! grep -Fq "include $policy;" "$config"; then
    test "$(grep -Fc "proxy_pass http://$upstream:8000/" "$config")" -eq "$expected"
    sed -i "s|proxy_pass http://$upstream:8000/|proxy_pass https://$upstream:8000/|g; /ssl_early_data off;/a\\    include $policy;" "$config"
fi

test "$(grep -Fc "proxy_pass https://$upstream:8000/" "$config")" -eq "$expected"
test "$(grep -Fc "include $policy;" "$config")" -eq 1
if grep -Fq "proxy_pass http://$upstream:8000" "$config"; then
    echo 'Plaintext API upstream is forbidden' >&2
    exit 1
fi
nginx -t
exec nginx -g 'daemon off;'
