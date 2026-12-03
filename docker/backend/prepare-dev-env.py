#!/usr/bin/env python3
"""Generate missing local Compose secrets without displaying their values."""

import os
import secrets
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / ".env.compose.dev"
SECRET_NAMES = ("POSTGRES_RUNTIME_PASSWORD", "SKATERS_REDIS_PASSWORD")


def main() -> None:
    if not ENV_FILE.is_file() or ENV_FILE.is_symlink():
        raise SystemExit("Expected a regular .env.compose.dev file at the repository root")

    lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    changed = []
    for name in SECRET_NAMES:
        indices = [
            index for index, line in enumerate(lines)
            if line.strip() and not line.lstrip().startswith("#")
            and line.partition("=")[0].strip() == name
        ]
        if len(indices) > 1:
            raise SystemExit(f"Duplicate {name} entries; refusing to modify the file")
        if indices and lines[indices[0]].partition("=")[2].strip():
            continue
        entry = f"{name}={secrets.token_hex(32)}"
        if indices:
            lines[indices[0]] = entry
        else:
            lines.append(entry)
        changed.append(name)

    if changed:
        ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.chmod(ENV_FILE, 0o600)
    print("Development credentials configured:", ", ".join(changed) if changed else "already present")
    print("Secret values were not printed. The environment file remains outside Git.")


if __name__ == "__main__":
    main()
