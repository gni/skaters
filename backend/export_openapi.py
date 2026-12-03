"""Export the full API contract without loading deployment secrets or connecting to a database."""

import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def main() -> None:
    backend = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix="skaters-openapi-") as directory:
        scratch = Path(directory)
        shutil.copytree(
            backend / "app",
            scratch / "app",
            ignore=shutil.ignore_patterns(".env*", "__pycache__", "*.pyc"),
        )
        env = {
            "PATH": os.defpath,
            "PYTHONDONTWRITEBYTECODE": "1",
            "DATABASE_URL": "sqlite:///:memory:",
            "SECRET_KEY": secrets.token_hex(32),
            "COOKIE_SECURE": "false",
            "CORS_ORIGINS": json.dumps(["http://localhost:3000"]),
            "SKATERS_SHARED_AUTH_LIMITS": "0",
            "API_DOCS_ENABLED": "false",
        }
        for feature in (
            "PUBLIC_REGISTRATION",
            "YOUTH_REGISTRATION",
            "LIVE_LOCATION",
            "MEETUPS",
            "GUARDIAN_PAIRING",
            "ADMIN_API",
        ):
            env[f"{feature}_ENABLED"] = "true"
        def export_surface(surface: str) -> dict:
            surface_env = {**env, "SKATERS_SERVICE_SURFACE": surface}
            if surface == "private":
                surface_env.update(
                    COOKIE_SECURE="true",
                    COOKIE_SAMESITE="strict",
                    SKATERS_SHARED_AUTH_LIMITS="1",
                )
            result = subprocess.run(
                [
                    sys.executable,
                    "-B",
                    "-c",
                    "import json; from app.main import app; print(json.dumps(app.openapi(), allow_nan=False))",
                ],
                cwd=scratch,
                env=surface_env,
                check=True,
                stdout=subprocess.PIPE,
                text=True,
            )
            return json.loads(result.stdout)

        def merge_definitions(target: dict, source: dict, section: str) -> None:
            for name, definition in source.items():
                if name in target and target[name] != definition:
                    raise ValueError(f"Conflicting OpenAPI definition: {section}/{name}")
                target[name] = definition

        public_schema = export_surface("public")
        private_schema = export_surface("private")
        # Keep the public authentication contract. The private login has a
        # different request body at the same URL. Add the administrative API
        # to the shared client contract without changing either runtime surface.
        admin_paths = {
            path: definition
            for path, definition in private_schema["paths"].items()
            if path.startswith("/admin/")
        }
        merge_definitions(public_schema["paths"], admin_paths, "paths")
        components = public_schema.setdefault("components", {})
        for section, definitions in private_schema.get("components", {}).items():
            merge_definitions(components.setdefault(section, {}), definitions, section)
        print(json.dumps(public_schema, sort_keys=True, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
