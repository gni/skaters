import argparse
import sys
import warnings
from base64 import b32encode
from getpass import GetPassWarning, getpass
from secrets import token_bytes
from urllib.parse import quote, urlencode

from sqlalchemy.exc import SQLAlchemyError

from app.modules.auth import admin_mfa
from app.modules.auth.public import get_enrollment_snapshot, save_enrollment
from app.shared.db.session import SessionLocal


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("enroll", "rotate"))
    action = parser.parse_args().action
    if not sys.stdin.isatty() or not sys.stdout.isatty() or not sys.stderr.isatty():
        raise SystemExit(
            "Administrator MFA setup requires a private interactive terminal."
        )

    try:
        email = input("Administrator email: ").strip()
        with SessionLocal() as session:
            snapshot = get_enrollment_snapshot(session, email)
            if snapshot is None:
                raise SystemExit("No active administrator matches that account.")
            user_id = snapshot.account.id
            account_email = snapshot.account.email
            previous = snapshot.previous
        if (previous is None) != (action == "enroll"):
            raise SystemExit(
                "Use enroll for a new factor or rotate to replace an existing factor."
            )

        secret = token_bytes(admin_mfa.SECRET_BYTES)
        encrypted = admin_mfa.encrypt_secret(user_id, secret)
        encoded = b32encode(secret).decode("ascii")
        label = quote(f"Skaters:{account_email}", safe="")
        parameters = urlencode(
            {
                "secret": encoded,
                "issuer": "Skaters",
                "algorithm": "SHA1",
                "digits": 6,
                "period": 30,
            }
        )
        print(
            "Enter this setup key in your authenticator. Do not share it or save the terminal output."
        )
        print(
            f"Setup key: {encoded}\nAuthenticator URI: otpauth://totp/{label}?{parameters}",
            flush=True,
        )
        with warnings.catch_warnings():
            warnings.simplefilter("error", GetPassWarning)
            code = getpass("Code from the new authenticator: ")
        step = admin_mfa.matching_step(secret, code)
        if step is None:
            raise SystemExit("Authenticator code did not match; no changes were made.")

        with SessionLocal.begin() as session:
            if not save_enrollment(session, snapshot, encrypted, step):
                raise SystemExit(
                    "Administrator account or factor changed; no changes were made."
                )
    except (EOFError, KeyboardInterrupt, GetPassWarning):
        raise SystemExit("Administrator MFA setup cancelled.") from None
    except admin_mfa.AdminMfaConfigurationError as exc:
        raise SystemExit(str(exc)) from None
    except SQLAlchemyError:
        raise SystemExit(
            "Administrator MFA setup failed. Verify database connectivity and migrations."
        ) from None
    print(
        "Administrator authenticator saved and existing sessions revoked. Sign in using a fresh code."
    )


if __name__ == "__main__":
    main()
