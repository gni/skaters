"""Run certificate tooling in an isolated development-only Docker helper."""
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

IMAGE = 'skaters-dev-pq-openssl:alpine3.23'
DOCKERFILE = Path(__file__).with_name('Dockerfile.dev-pq-openssl')


def capable(command):
    try:
        return subprocess.run([*command, 'genpkey', '-algorithm', 'ML-DSA-65', '-out', '/dev/null'], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False).returncode == 0
    except FileNotFoundError:
        return False


class OpenSSL:
    def __init__(self, directory, *, network=False):
        self.directory = Path(directory).resolve(strict=True)
        self.network = network
        if not shutil.which('docker'):
            raise RuntimeError('Docker is required for development certificate generation and verification.')
        print('Preparing isolated Docker OpenSSL helper.', flush=True)
        with tempfile.TemporaryDirectory(prefix='skaters-pq-build-') as context:
            subprocess.run(['docker', 'build', '--tag', IMAGE, '--file', '-', context], input=DOCKERFILE.read_bytes(), check=True)
        self.container = True
        self.command = ['docker', 'run', '--rm', '-i', '--user', f'{os.getuid()}:{os.getgid()}', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only', '--network', 'host' if network else 'none']
        if not capable([*self.command, IMAGE]):
            raise RuntimeError('Docker OpenSSL helper does not support ML-DSA-65')

    def run(self, *args, **kwargs):
        command = list(self.command)
        if self.container:
            # Mount only this development credential directory, never the repo,
            # production PKI, Docker socket or the operator home directory.
            mount = f'type=bind,source={self.directory},target=/pq'
            if self.network:
                mount += ',readonly'
            command.extend(['--mount', mount, IMAGE])
            mapped = []
            for arg in args:
                if isinstance(arg, Path):
                    mapped.append('/pq/' + arg.resolve().relative_to(self.directory).as_posix())
                else:
                    mapped.append(str(arg))
            args = mapped
        return subprocess.run([*command, *map(str, args)], **kwargs)
