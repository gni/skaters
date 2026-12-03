"""Create a named adult account from an operator terminal, never at startup."""

import argparse
import sys
import warnings
from getpass import GetPassWarning, getpass
from hmac import compare_digest

from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.modules.auth import contracts as schemas
from app.modules.users.repo import UserRepository
from app.shared.db.session import SessionLocal
from app.shared.security import password as security


def provision_account(email: str, password: str, *, admin: bool = False) -> None:
    if not 20 <= len(password) <= 256 or len(password.strip()) < 20:
        raise ValueError(
            "Use a unique password of 20 to 256 characters, excluding surrounding whitespace from the minimum."
        )
    try:
        account = schemas.UserCreate(
            email=email.strip(), password=password, is_youth=False
        )
    except ValidationError:
        raise ValueError("Invalid email or password.") from None

    try:
        with SessionLocal.begin() as session:
            users = UserRepository(session)
            if users.get_by_email(account.email) is not None:
                raise ValueError("That account already exists; nothing was changed.")
            user = users.create(account, security.get_password_hash(account.password))
            user.is_superuser = admin
    except IntegrityError:
        raise ValueError(
            "Account conflicts with an existing record; nothing was changed."
        ) from None
    except SQLAlchemyError:
        raise ValueError(
            "Account creation failed. Check database connectivity and migration status."
        ) from None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--admin",
        action="store_true",
        help="Create an application administrator instead of an ordinary account.",
    )
    args = parser.parse_args()
    if not sys.stdin.isatty():
        raise SystemExit("Account provisioning requires an interactive terminal.")

    try:
        email = input("Account email: ")
        with warnings.catch_warnings():
            warnings.simplefilter("error", GetPassWarning)
            password = getpass("New password: ")
            confirmation = getpass("Repeat password: ")
        if not compare_digest(password.encode("utf-8"), confirmation.encode("utf-8")):
            raise ValueError("Passwords do not match; nothing was changed.")
        provision_account(email, password, admin=args.admin)
    except (EOFError, KeyboardInterrupt, GetPassWarning):
        raise SystemExit(
            "Account provisioning cancelled; nothing was changed."
        ) from None
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    print(
        "Application administrator created."
        if args.admin
        else "Ordinary account created."
    )


if __name__ == "__main__":
    main()
