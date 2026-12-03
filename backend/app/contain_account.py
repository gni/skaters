"""Disable a compromised account from a trusted operator terminal."""

import argparse

from sqlalchemy.exc import SQLAlchemyError

from app.modules.auth.public import revoke_account_credentials
from app.modules.guardians.public import revoke_account_pairings
from app.modules.location.public import invalidate_account_revisions, revoke_account_shares
from app.modules.meetups.public import revoke_account_spots
from app.modules.users.public import deactivate_account
from app.shared.db.session import SessionLocal


def contain_account(user_id: int) -> bool:
    if not 1 <= user_id <= 2**63 - 1:
        raise ValueError("Account ID is outside the valid range.")

    with SessionLocal.begin() as session:
        if not deactivate_account(session, user_id):
            return False
        revoke_account_credentials(session, user_id)
        revoke_account_pairings(session, user_id)
        revoke_account_shares(session, user_id)
        revoke_account_spots(session, user_id)
        invalidate_account_revisions(session, user_id)
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "user_id", type=int, help="Numeric ID of the account to disable."
    )
    parser.add_argument(
        "--confirm", action="store_true", help="Confirm the account should be disabled."
    )
    args = parser.parse_args()
    if not args.confirm:
        parser.error("--confirm is required to disable an account")
    try:
        found = contain_account(args.user_id)
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    except SQLAlchemyError:
        raise SystemExit(
            "Containment failed. Check database connectivity and migration status."
        ) from None
    if not found:
        raise SystemExit("Account not found; nothing was changed.")
    print(
        f"Account {args.user_id} disabled; sessions, verification challenges, guardian pairings, location shares, and meetup pins invalidated."
    )


if __name__ == "__main__":
    main()
