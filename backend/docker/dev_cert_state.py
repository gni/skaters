"""Shared, development-only certificate lifecycle primitives (POSIX hosts)."""
import fcntl
import os
import shutil
import stat
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def require_private_directory(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise RuntimeError(f'{path.name} must be a real operator-owned directory with mode 0700')


def require_file(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_size == 0:
        raise RuntimeError(f'Invalid development credential file: {path.name}')


@contextmanager
def lifecycle(state):
    if state.parent != ROOT or state.name not in {'.skaters-dev-pq', '.skaters-dev-tls'}:
        raise RuntimeError('Only isolated development certificate directories are supported')
    lock = state.with_name(state.name + '.lock')
    fd = os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode) or os.fstat(fd).st_uid != os.getuid():
            raise RuntimeError('Invalid development certificate lock')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        previous = state.with_name(state.name + '.previous')
        if previous.exists() or previous.is_symlink():
            raise RuntimeError(f'Interrupted certificate rotation: inspect {previous.name} and {state.name} before proceeding; credentials will not be overwritten')
        yield previous
    finally:
        os.close(fd)


def require_stopped(project):
    if project not in {'skaters-dev', 'skaters-dev-pq'}:
        raise RuntimeError('Refusing to operate on a non-development project')
    result = subprocess.run(['docker', 'ps', '-aq', '--filter', f'label=com.docker.compose.project={project}'], check=True, stdout=subprocess.PIPE, text=True)
    if result.stdout.strip():
        raise RuntimeError(f'Project {project} still has containers. Run its Make down target before renewing certificates.')


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(state, previous, generate, validate, *, replace=False):
    staging = Path(tempfile.mkdtemp(prefix=state.name + '-init-', dir=ROOT))
    try:
        generate(staging)
        validate(staging)
        # Never move existing credentials until every replacement is validated.
        for path in staging.rglob('*'):
            if path.is_file():
                with path.open('rb') as stream:
                    os.fsync(stream.fileno())
        for path in sorted((p for p in staging.rglob('*') if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
            sync_directory(path)
        sync_directory(staging)
        if replace:
            require_private_directory(state)
            state.rename(previous)
            sync_directory(ROOT)
        try:
            staging.rename(state)
        except OSError:
            if replace and not state.exists():
                previous.rename(state)
                sync_directory(ROOT)
            raise
        sync_directory(ROOT)
        if replace:
            shutil.rmtree(previous)
            sync_directory(ROOT)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
