#!/usr/bin/env python3
"""Check hybrid ingress and reject classical-only key exchange."""
import subprocess
import time
from pathlib import Path
from dev_pq_openssl import OpenSSL


def main():
    directory = Path(__file__).resolve().parents[2] / '.skaters-dev-pq/public'
    tool = OpenSSL(directory, network=True)
    common = ['s_client', '-connect', '127.0.0.1:3443', '-servername', 'localhost', '-verify_hostname', 'localhost', '-verify_return_error', '-CAfile', directory / 'fullchain.pem', '-tls1_3', '-brief']
    def handshake(group):
        return tool.run(*common, '-groups', group, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=30, check=False)
    for attempt in range(5):
        result = handshake('X25519MLKEM768')
        if result.returncode == 0 or 'connection refused' not in result.stdout.lower():
            break
        if attempt < 4:
            time.sleep(1)
    if result.returncode or 'x25519mlkem768' not in result.stdout.lower() or 'Verification: OK' not in result.stdout:
        raise RuntimeError('Public hybrid handshake failed:\n' + result.stdout)
    rejected = handshake('X25519')
    if rejected.returncode == 0 or 'alert' not in rejected.stdout.lower():
        raise RuntimeError('Classical-only handshake was not conclusively rejected:\n' + rejected.stdout)
    print('Public hybrid handshake passed; classical-only key exchange rejected.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error)) from None
