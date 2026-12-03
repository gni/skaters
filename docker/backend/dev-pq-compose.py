#!/usr/bin/env python3
"""Invoke the isolated Compose stack without inherited deployment credentials."""
import os
import re
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
files = ('docker-compose.yml', 'docker-compose.dev-pq.yml')
variables = set()
for filename in files:
    variables.update(re.findall(r'(?<!\$)\$\{([A-Za-z_][A-Za-z0-9_]*)', (root / 'docker' / filename).read_text()))
environment = {key: value for key, value in os.environ.items() if key not in variables and not key.startswith('COMPOSE_')}
if len(sys.argv) < 2:
    raise SystemExit('A Docker Compose command is required')
try:
    raise SystemExit(subprocess.call(sys.argv[1:], cwd=root, env=environment))
except FileNotFoundError:
    raise SystemExit('Docker Compose is required for dev-pq') from None
