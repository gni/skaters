from cryptography.fernet import InvalidToken
from sqlalchemy import select

from app.modules.auth.models import AdminMfa
from app.modules.auth import admin_mfa
from app.shared.db.session import SessionLocal


def main() -> None:
    table = AdminMfa.__table__
    current = admin_mfa._cipher()
    previous = admin_mfa._previous_cipher()
    after = None
    updated = unchanged = failed = 0
    while True:
        statement = (
            select(table.c.user_id, table.c.encrypted_secret)
            .order_by(table.c.user_id)
            .limit(100)
        )
        if after is not None:
            statement = statement.where(table.c.user_id > after)
        with SessionLocal() as session:
            rows = session.execute(statement).all()
            if not rows:
                break
            for user_id, encrypted in rows:
                try:
                    plaintext, replacement = admin_mfa.open_enrollment(
                        encrypted, current, previous
                    )
                    binding = admin_mfa._binding(user_id)
                    if (
                        not plaintext.startswith(binding)
                        or len(plaintext) != len(binding) + admin_mfa.SECRET_BYTES
                    ):
                        raise InvalidToken()
                except InvalidToken:
                    failed += 1
                    continue
                if replacement is None:
                    unchanged += 1
                    continue
                result = session.execute(
                    table.update()
                    .where(
                        table.c.user_id == user_id,
                        table.c.encrypted_secret == encrypted,
                    )
                    .values(encrypted_secret=replacement)
                )
                if result.rowcount == 1:
                    updated += 1
                else:
                    failed += 1
            session.commit()
        after = rows[-1].user_id
    print(
        f"Updated: {updated}; already current: {unchanged}; unreadable or changed concurrently: {failed}"
    )
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
