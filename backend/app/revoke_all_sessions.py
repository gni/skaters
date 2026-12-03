"""Revoke all authentication sessions after a security incident.

Stop the API before executing a confirmed revocation to prevent new
sessions from being created during the operation.
"""

import argparse
import sys

from sqlalchemy import delete, func, select
from sqlalchemy.exc import SQLAlchemyError

from app.modules.auth.models import AuthSession
from app.shared.db.session import SessionLocal

CONFIRMATION = "REVOKE ALL SESSIONS"


def count_sessions() -> int:
    with SessionLocal() as session:
        return session.scalar(select(func.count()).select_from(AuthSession)) or 0


def revoke_all_sessions() -> int:
    with SessionLocal.begin() as session:
        result = session.execute(delete(AuthSession))
        return result.rowcount


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--confirm", action="store_true", help="Enable interactive session revocation"
    )
    args = parser.parse_args()

    try:
        if not args.confirm:
            print(
                f"{count_sessions()} sessions would be revoked. Stop the API before confirming."
            )
            return

        if not sys.stdin.isatty() or not sys.stdout.isatty():
            parser.error("Revocation requires an interactive terminal")

        answer = input(f"Type {CONFIRMATION} to continue: ")
        if answer != CONFIRMATION:
            raise SystemExit("Cancelled. No sessions were revoked.")

        count = revoke_all_sessions()
    except SQLAlchemyError:
        raise SystemExit(
            "Session revocation failed. Check database connectivity."
        ) from None

    print(
        f"Revoked {count} authentication sessions. User accounts and MFA enrollments were preserved."
    )


if __name__ == "__main__":
    main()
