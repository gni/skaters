"""Initialize one ordinary account in a dedicated development database."""

from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.config import development_account_credentials, development_bootstrap_enabled
from app.modules.auth import contracts as schemas
from app.modules.users.public import create_account, lock_and_check_accounts_exist
from app.shared.db.session import SessionLocal, engine
from app.shared.security import password as security


def main() -> None:
    if (
        not development_bootstrap_enabled()
        or engine.dialect.name != "postgresql"
    ):
        raise SystemExit(
            "Account bootstrap requires an explicitly enabled PostgreSQL development environment."
        )

    try:
        with SessionLocal.begin() as session:
            session.execute(text("SELECT pg_advisory_xact_lock(8736469162841061)"))
            session.execute(
                text(
                    "CREATE TABLE IF NOT EXISTS public.skaters_dev_bootstrap "
                    "(id integer PRIMARY KEY CHECK (id = 1))"
                )
            )
            if (
                session.scalar(
                    text("SELECT id FROM public.skaters_dev_bootstrap WHERE id = 1")
                )
                is not None
            ):
                return

            if not lock_and_check_accounts_exist(session):
                email, password = development_account_credentials()
                if not 16 <= len(password) <= 256:
                    raise SystemExit(
                        "Set DEV_ACCOUNT_PASSWORD to a development-only password of 16 to 256 characters."
                    )
                try:
                    account = schemas.UserCreate(
                        email=email,
                        username="dev_skater",
                        password=password,
                        is_youth=False,
                    )
                except ValidationError:
                    raise SystemExit(
                        "Set DEV_ACCOUNT_EMAIL to a valid email and check the development credentials."
                    ) from None
                create_account(session, account, security.get_password_hash(account.password))
            session.execute(text("INSERT INTO public.skaters_dev_bootstrap (id) VALUES (1)"))
    except SQLAlchemyError:
        raise SystemExit(
            "Development account bootstrap failed. Check database connectivity and migration status."
        ) from None


if __name__ == "__main__":
    main()
