#!/usr/bin/env python3
"""Initialize or explicitly renew isolated PQ development certificates."""
import base64
import os
import secrets
import shutil
import stat
import subprocess
import sys
from pathlib import Path
from dev_cert_state import lifecycle, publish, require_file, require_private_directory, require_stopped

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / '.skaters-dev-pq'
from dev_pq_openssl import OpenSSL

openssl_tool = None
DOMAINS = {
    'api': [('backend', 'backend', True), ('frontend', 'frontend', False), ('backend-probe', 'backend-probe', False)],
    'database': [('db', 'db', True), ('db-runtime', 'skaters_runtime', False), ('db-migrate', 'skaters_app', False)],
    'redis': [('redis', 'redis', True), ('redis-runtime', 'redis-runtime', False), ('redis-probe', 'redis-probe', False)],
}


def openssl(*args):
    if openssl_tool is None:
        raise RuntimeError('OpenSSL helper has not been initialized')
    openssl_tool.run(*args, check=True, stdout=subprocess.DEVNULL)


def write(path, content, mode=0o600):
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode), 'w') as stream:
        stream.write(content)
    path.chmod(mode)


def verify_key_pair(cert, key):
    def run(*args):
        return openssl_tool.run(*args, check=True, stdout=subprocess.PIPE).stdout
    if run('x509', '-in', cert, '-pubkey', '-noout') != run('pkey', '-in', key, '-pubout'):
        raise RuntimeError('Development certificate and key do not match')


def validate(directory):
    if directory.is_symlink() or not directory.is_dir() or directory.stat().st_uid != os.getuid() or stat.S_IMODE(directory.stat().st_mode) != 0o700:
        raise RuntimeError('PQ development directory must be owned by this user and mode 0700')
    required = ['compose.env', 'backend.env', 'ride-data-key/key', 'public/fullchain.pem', 'public/privkey.pem']
    for roles in DOMAINS.values():
        for role, _, _ in roles:
            required.extend(f'{role}/{name}' for name in ('ca.crt', 'tls.crt', 'tls.key'))
    for name in required:
        path = directory / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
            raise RuntimeError(f'Incomplete PQ development credentials: {name}; refusing to regenerate keys')
    for roles in DOMAINS.values():
        for role, cn, server in roles:
            path = directory / role
            openssl('x509', '-in', path / 'tls.crt', '-checkend', '86400', '-noout')
            args = ['verify', '-purpose', 'sslserver' if server else 'sslclient', '-CAfile', path / 'ca.crt']
            if server:
                args += ['-verify_hostname', cn]
            openssl(*args, path / 'tls.crt')
            verify_key_pair(path / 'tls.crt', path / 'tls.key')
    openssl('x509', '-in', directory / 'public/fullchain.pem', '-checkend', '86400', '-noout')
    openssl('verify', '-purpose', 'sslserver', '-verify_hostname', 'localhost', '-CAfile', directory / 'public/fullchain.pem', directory / 'public/fullchain.pem')
    verify_key_pair(directory / 'public/fullchain.pem', directory / 'public/privkey.pem')


def generate(directory, *, renew=False):
    # The enclosing host directory is 0700. Individual role directories are
    # mounted separately into containers with different non-root UIDs. libpq
    # and PostgreSQL copy their keys to process-owned 0600 files before use.
    for domain, roles in DOMAINS.items():
        ca = directory / f'.ca-{domain}'
        ca.mkdir(mode=0o700)
        openssl('genpkey', '-algorithm', 'ML-DSA-65', '-out', ca / 'key')
        openssl('req', '-new', '-x509', '-key', ca / 'key', '-out', ca / 'cert', '-days', '180', '-subj', f'/CN=Skaters local PQ {domain}', '-set_serial', '0x' + secrets.token_hex(19), '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-addext', 'subjectKeyIdentifier=hash')
        for role, cn, server in roles:
            path = directory / role
            path.mkdir(mode=0o755)
            path.chmod(0o755)
            openssl('genpkey', '-algorithm', 'ML-DSA-65', '-out', path / 'tls.key')
            openssl('req', '-new', '-key', path / 'tls.key', '-out', ca / 'request', '-subj', f'/CN={cn}')
            extensions = 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,' + ('serverAuth' if server else 'clientAuth') + '\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n'
            if server:
                extensions += f'subjectAltName=DNS:{cn}\n'
            (ca / 'extensions').write_text(extensions)
            openssl('x509', '-req', '-in', ca / 'request', '-CA', ca / 'cert', '-CAkey', ca / 'key', '-set_serial', '0x' + secrets.token_hex(19), '-days', '90', '-extfile', ca / 'extensions', '-out', path / 'tls.crt')
            shutil.copyfile(ca / 'cert', path / 'ca.crt')
            for name in ('tls.key', 'tls.crt', 'ca.crt'):
                (path / name).chmod(0o644)
        # Development-only one-time CA: do not retain its signing key.
        shutil.rmtree(ca)
    public = directory / 'public'
    public.mkdir(mode=0o755)
    public.chmod(0o755)
    openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-noenc', '-keyout', public / 'privkey.pem', '-out', public / 'fullchain.pem', '-days', '90', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-addext', 'extendedKeyUsage=serverAuth', '-addext', 'keyUsage=critical,digitalSignature', '-addext', 'basicConstraints=critical,CA:FALSE')
    (public / 'privkey.pem').chmod(0o644)
    (public / 'fullchain.pem').chmod(0o644)
    ride = directory / 'ride-data-key'
    ride.mkdir(mode=0o755)
    ride.chmod(0o755)
    if renew:
        # Preserve every long-lived secret byte-for-byte, including the key
        # required to decrypt existing ride records.
        require_private_directory(STATE)
        if (STATE / 'ride-data-key').is_symlink():
            raise RuntimeError('Invalid ride key directory')
        for name in ('compose.env', 'backend.env', 'ride-data-key/key'):
            source = STATE / name
            require_file(source)
            shutil.copyfile(source, directory / name)
            (directory / name).chmod(0o644 if name == 'ride-data-key/key' else 0o600)
        return
    write(ride / 'key', secrets.token_hex(32) + '\n', 0o644)
    values = {name: secrets.token_hex(32) for name in ('POSTGRES_ADMIN_PASSWORD', 'POSTGRES_APP_PASSWORD', 'POSTGRES_RUNTIME_PASSWORD', 'SKATERS_REDIS_PASSWORD', 'SKATERS_EMAIL_QUEUE_KEY')}
    values.update(SKATERS_ORIGIN='https://localhost:3443', SKATERS_HTTPS_PORT='3443', SKATERS_BIND_ADDRESS='127.0.0.1')
    write(directory / 'compose.env', ''.join(f'{name}={value}\n' for name, value in values.items()))
    write(directory / 'backend.env', 'SECRET_KEY=' + secrets.token_hex(64) + '\nALGORITHM=HS512\nSKATERS_ADMIN_MFA_KEY=' + base64.urlsafe_b64encode(secrets.token_bytes(32)).decode() + '\nCOOKIE_SECURE=true\nCOOKIE_SAMESITE=lax\n')


def main():
    global openssl_tool
    os.umask(0o077)
    if sys.argv[1:] not in ([], ['--renew']):
        raise RuntimeError('Usage: dev-pq-init.py [--renew]')
    renew = sys.argv[1:] == ['--renew']
    with lifecycle(STATE) as previous:
        exists = STATE.exists() or STATE.is_symlink()
        if exists:
            require_private_directory(STATE)
        if exists and not renew:
            openssl_tool = OpenSSL(STATE)
            validate(STATE)
            print('Existing isolated PQ development credentials validated.')
            return
        require_stopped('skaters-dev-pq')
        if renew and not exists:
            raise RuntimeError('No existing PQ credential set; run make dev-pq-init first')
        def prepare(directory):
            global openssl_tool
            openssl_tool = OpenSSL(directory)
            generate(directory, renew=renew)
        publish(STATE, previous, prepare, validate, replace=renew)
        print('Development certificates renewed; persistent secrets preserved.' if renew else 'Local PQ development credentials created. No production keys were used.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        raise SystemExit(f'PQ development initialization failed: {error}. A working ML-DSA-capable OpenSSL or local Docker helper is required.') from None
