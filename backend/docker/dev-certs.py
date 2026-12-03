#!/usr/bin/env python3
"""Docker-generated localhost TLS for normal development, never production."""
import os
import subprocess
import sys
from pathlib import Path
from dev_cert_state import ROOT, lifecycle, publish, require_file, require_private_directory, require_stopped
from dev_pq_openssl import OpenSSL

STATE = ROOT / '.skaters-dev-tls'


def validate(directory):
    require_private_directory(directory)
    cert = directory / 'public/fullchain.pem'
    key = directory / 'public/privkey.pem'
    if (directory / 'public').is_symlink():
        raise RuntimeError('Invalid development certificate directory')
    require_file(cert)
    require_file(key)
    tool = OpenSSL(directory)
    def run(*args):
        return tool.run(*args, check=True, stdout=subprocess.PIPE).stdout
    run('x509', '-in', cert, '-checkend', '86400', '-noout')
    run('verify', '-purpose', 'sslserver', '-verify_hostname', 'localhost', '-CAfile', cert, cert)
    if run('x509', '-in', cert, '-pubkey', '-noout') != run('pkey', '-in', key, '-pubout'):
        raise RuntimeError('Development TLS certificate and key do not match')


def generate(directory):
    tool = OpenSSL(directory)
    public = directory / 'public'
    public.mkdir(mode=0o755)
    public.chmod(0o755)
    tool.run('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-noenc', '-keyout', public / 'privkey.pem', '-out', public / 'fullchain.pem', '-days', '90', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1', '-addext', 'extendedKeyUsage=serverAuth', '-addext', 'keyUsage=critical,digitalSignature', '-addext', 'basicConstraints=critical,CA:FALSE', check=True)
    # The enclosing host directory is 0700; individual files must be readable
    # by the development frontend container's UID through its bind mount.
    (public / 'privkey.pem').chmod(0o644)
    (public / 'fullchain.pem').chmod(0o644)


def main():
    os.umask(0o077)
    if sys.argv[1:] not in ([], ['--renew']):
        raise RuntimeError('Usage: dev-certs.py [--renew]')
    renew = sys.argv[1:] == ['--renew']
    with lifecycle(STATE) as previous:
        exists = STATE.exists() or STATE.is_symlink()
        if exists:
            require_private_directory(STATE)
        if exists and not renew:
            validate(STATE)
            print('Existing normal development certificate retained.')
            return
        require_stopped('skaters-dev')
        publish(STATE, previous, generate, validate, replace=exists)
        print('Development-only localhost certificate ready in .skaters-dev-tls. Trust the new certificate on your client.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        raise SystemExit(f'Development TLS failed: {error}') from None
