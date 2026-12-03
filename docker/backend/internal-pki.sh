#!/usr/bin/env bash
set -euo pipefail
umask 077

usage() {
    printf '%s\n' \
        'Usage: bash docker/backend/internal-pki.sh init DOMAIN CA_DIRECTORY' \
        '       bash docker/backend/internal-pki.sh issue CA_DIRECTORY ROLE OUTPUT_DIRECTORY' \
        'Domains: public-api, console-api, database, redis, maps' \
        'Roles: backend, frontend, backend-probe, console-backend, console-frontend, console-probe, db, db-runtime, db-migrate, redis, redis-runtime, redis-probe' >&2
    exit 2
}

command -v openssl >/dev/null || { echo 'OpenSSL 3.5 or newer is required.' >&2; exit 127; }
[[ $# -ge 1 ]] || usage
operation=$1
shift
staging=''
cleanup() {
    if [[ -n "$staging" ]]; then rm -rf -- "$staging"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

prepare_output() {
    output=$1
    [[ ! -e "$output" && ! -L "$output" ]] || { echo 'Output already exists; refusing to overwrite keys.' >&2; exit 1; }
    staging=$(mktemp -d -- "$(dirname -- "$output")/.skaters-pki.XXXXXXXX")
}

publish() {
    mv -T -n -- "$staging" "$output"
    [[ ! -e "$staging" ]] || { echo 'Output appeared concurrently; no keys were replaced.' >&2; exit 1; }
    staging=''
}

case "$operation" in
    init)
        [[ $# -eq 2 ]] || usage
        domain=$1
        case "$domain" in public-api|console-api|database|redis|maps) ;; *) usage ;; esac
        prepare_output "$2"
        openssl genpkey -algorithm ML-DSA-65 -aes-256-cbc -out "$staging/ca.key"
        openssl req -new -x509 -key "$staging/ca.key" -out "$staging/ca.crt" \
            -days 3650 -subj "/CN=Skaters $domain CA" \
            -set_serial "0x$(openssl rand -hex 19)" \
            -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
            -addext 'keyUsage=critical,keyCertSign,cRLSign' \
            -addext 'subjectKeyIdentifier=hash'
        openssl verify -check_ss_sig -CAfile "$staging/ca.crt" "$staging/ca.crt"
        printf '%s\n' "$domain" > "$staging/domain"
        publish
        printf 'Private CA created for %s. Keep its encrypted key offline.\n' "$domain"
        ;;
    issue)
        [[ $# -eq 3 ]] || usage
        ca=$1
        role=$2
        case "$role" in
            backend) domain=public-api; cn=backend; purpose=serverAuth ;;
            frontend|backend-probe) domain=public-api; cn=$role; purpose=clientAuth ;;
            console-backend) domain=console-api; cn=console-backend; purpose=serverAuth ;;
            console-frontend|console-probe) domain=console-api; cn=$role; purpose=clientAuth ;;
            db) domain=database; cn=db; purpose=serverAuth ;;
            db-runtime) domain=database; cn=skaters_runtime; purpose=clientAuth ;;
            db-migrate) domain=database; cn=skaters_app; purpose=clientAuth ;;
            redis) domain=redis; cn=redis; purpose=serverAuth ;;
            redis-runtime|redis-probe) domain=redis; cn=$role; purpose=clientAuth ;;
            maps-routing|maps-tiles|maps-geocoder) domain=maps; cn=$role; purpose=serverAuth ;;
            maps-routing-client|maps-frontend) domain=maps; cn=$role; purpose=clientAuth ;;
            *) usage ;;
        esac
        [[ -f "$ca/ca.crt" && -f "$ca/ca.key" && -f "$ca/domain" ]] || { echo 'CA directory is incomplete.' >&2; exit 1; }
        [[ $(<"$ca/domain") == "$domain" ]] || { echo 'Role does not belong to this trust domain.' >&2; exit 1; }
        openssl x509 -in "$ca/ca.crt" -checkend 7776000 -noout
        prepare_output "$3"
        openssl genpkey -algorithm ML-DSA-65 -out "$staging/tls.key"
        openssl req -new -key "$staging/tls.key" -out "$staging/tls.csr" -subj "/CN=$cn"
        {
            printf '%s\n' 'basicConstraints=critical,CA:FALSE' 'keyUsage=critical,digitalSignature' \
                "extendedKeyUsage=critical,$purpose" 'subjectKeyIdentifier=hash' 'authorityKeyIdentifier=keyid,issuer'
            if [[ "$purpose" == serverAuth ]]; then printf 'subjectAltName=DNS:%s\n' "$cn"; fi
        } > "$staging/extensions.cnf"
        openssl x509 -req -in "$staging/tls.csr" -CA "$ca/ca.crt" -CAkey "$ca/ca.key" \
            -set_serial "0x$(openssl rand -hex 19)" -days 90 \
            -extfile "$staging/extensions.cnf" -out "$staging/tls.crt"
        if [[ "$purpose" == serverAuth ]]; then
            openssl verify -purpose sslserver -verify_hostname "$cn" -CAfile "$ca/ca.crt" "$staging/tls.crt"
        else
            openssl verify -purpose sslclient -CAfile "$ca/ca.crt" "$staging/tls.crt"
        fi
        cp -- "$ca/ca.crt" "$staging/ca.crt"
        rm -- "$staging/tls.csr" "$staging/extensions.cnf"
        chmod 600 "$staging/tls.key"
        chmod 644 "$staging/tls.crt" "$staging/ca.crt"
        publish
        printf 'Issued %s certificate for %s. Valid for 90 days.\n' "$purpose" "$role"
        ;;
    *) usage ;;
esac
