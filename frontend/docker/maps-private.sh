#!/bin/sh
set -eu
config=/etc/nginx/skaters-maps.conf
for file in ca.crt tls.crt tls.key; do
    test -s "/run/skaters-map-client/$file" || exit 1
done
# This config is copied into the container writable layer before rewriting.
if ! grep -Fq 'proxy_ssl_name maps-tiles;' "$config"; then
    test "$(grep -Fc 'proxy_pass http://' "$config")" -eq 2
    sed -i 's|proxy_pass http://|proxy_pass https://|g' "$config"
    # Use the DNS name without a port for certificate verification.
    sed -i '/proxy_pass https:\/\/\$tiles_backend/a\    proxy_ssl_name maps-tiles;\n    include /etc/nginx/skaters-map-tls.conf;' "$config"
    sed -i '/proxy_pass https:\/\/\$geocoder_backend/a\    proxy_ssl_name maps-geocoder;\n    include /etc/nginx/skaters-map-tls.conf;' "$config"
fi
test "$(grep -Fc 'proxy_pass https://' "$config")" -eq 2
test "$(grep -Fc 'include /etc/nginx/skaters-map-tls.conf;' "$config")" -eq 2
! grep -Fq 'proxy_pass http://' "$config"
exec /bin/sh /etc/nginx/skaters-internal-upstream.sh backend
