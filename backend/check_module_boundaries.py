"""Reject direct imports of another business module's private implementation."""

import ast
import importlib.util
from pathlib import Path


def imports(tree: ast.AST, package: str):
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            yield from ((node.lineno, alias.name) for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            target = node.module or ""
            if node.level:
                target = importlib.util.resolve_name("." * node.level + target, package)
            yield node.lineno, target
            for alias in node.names:
                yield node.lineno, f"{target}.{alias.name}"


def main() -> None:
    app = Path(__file__).resolve().parent / "app"
    violations: set[str] = set()
    for root in (app / "modules", app / "shared"):
        for path in sorted(root.rglob("*.py")):
            parts = path.relative_to(app).parts
            owner = parts[1] if parts[0] == "modules" else None
            package = ".".join(("app", *parts[:-1]))
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for line, target in imports(tree, package):
                target_parts = target.split(".")
                # The registry is reserved for composition, Alembic and explicit
                # integration adapters, not business or shared implementation code.
                if target_parts[:2] in (
                    ["app", "models"],
                    ["app", "repository"],
                    ["app", "crud"],
                    ["app", "dependencies"],
                    ["app", "unit_of_work"],
                    ["app", "settings"],
                ):
                    violations.add(
                        f"{path.relative_to(app.parent)}:{line}: {target} (legacy infrastructure facade)"
                    )
                    continue
                if (
                    owner is not None
                    and path.name in ("endpoint.py", "handler.py")
                    and target_parts[:4] == ["app", "shared", "db", "dependencies"]
                ):
                    violations.add(
                        f"{path.relative_to(app.parent)}:{line}: {target} (synchronous request dependency)"
                    )
                    continue
                if target_parts[:2] in (
                    ["app", "worker"],
                    ["app", "email_worker"],
                    ["app", "maintenance_worker"],
                ):
                    violations.add(
                        f"{path.relative_to(app.parent)}:{line}: {target} (worker entrypoint dependency)"
                    )
                    continue
                if target_parts[:3] == ["app", "integrations", "auth_accounts"]:
                    allowed = {
                        "modules/auth/async_sessions.py",
                        "modules/auth/sessions.py",
                    }
                    if path.relative_to(app).as_posix() not in allowed:
                        violations.add(
                            f"{path.relative_to(app.parent)}:{line}: {target} (restricted session authorization adapter)"
                        )
                    continue
                if target_parts[:3] == ["app", "integrations", "challenge_authorization"]:
                    allowed = {
                        "modules/auth/email_verification.py",
                        "modules/auth/reset_delivery.py",
                    }
                    if path.relative_to(app).as_posix() not in allowed:
                        violations.add(
                            f"{path.relative_to(app.parent)}:{line}: {target} (transitional challenge authorization)"
                        )
                    continue
                authorization_adapters = {
                    "guardian_authorization": "modules/guardians/features/list_pairings/repo.py",
                    "location_authorization": "modules/location/support.py",
                }
                if target_parts[:2] == ["app", "integrations"] and len(target_parts) >= 3:
                    allowed_path = authorization_adapters.get(target_parts[2])
                    if allowed_path is not None:
                        if path.relative_to(app).as_posix() != allowed_path:
                            violations.add(
                                f"{path.relative_to(app.parent)}:{line}: {target} (restricted authorization adapter)"
                            )
                        continue
                if target_parts[:2] != ["app", "modules"] or len(target_parts) < 3:
                    continue
                if owner == target_parts[2]:
                    continue
                # Public operations and typed data contracts are permitted across domains.
                if owner is not None and target_parts[3:4] in (["public"], ["contracts"]):
                    continue
                violations.add(f"{path.relative_to(app.parent)}:{line}: {target}")
    if violations:
        raise SystemExit("Private module imports:\n" + "\n".join(sorted(violations)))
    print("Direct backend module boundary check passed")


if __name__ == "__main__":
    main()
