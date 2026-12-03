"""Migrate private GPS history in bounded transactions without logging its contents."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.rides.encryption import decrypt_path, encrypt_path, encryption_mode, is_encrypted, validate_configuration
from app.modules.rides.models import FreeRide
from app.shared.db.session import engine


def main() -> None:
    if encryption_mode() not in {"migrate", "required"}:
        raise SystemExit("Ride encryption must be enabled")
    validate_configuration()
    cursor = 0
    migrated = 0
    verified = 0
    while True:
        with Session(engine) as session, session.begin():
            statement = select(FreeRide).where(FreeRide.id > cursor).order_by(FreeRide.id).limit(50).with_for_update()
            rows = list(session.scalars(statement))
            if not rows:
                break
            for row in rows:
                cursor = row.id
                if is_encrypted(row.stored_path):
                    decrypt_path(row.stored_path, row.user_uuid, row.id)
                    verified += 1
                    continue
                if encryption_mode() != "migrate" or not isinstance(row.stored_path, list):
                    raise RuntimeError("Invalid or unmigrated ride record; migration stopped")
                row.stored_path = encrypt_path(row.stored_path, row.user_uuid, row.id)
                migrated += 1
    print(f"Ride paths migrated: {migrated}; previously encrypted paths verified: {verified}")


if __name__ == "__main__":
    main()
