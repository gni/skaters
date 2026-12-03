from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.auth.public import Principal
from app.modules.guardians.contracts import Pairing, SharedCheckIn
from app.modules.guardians.features.list_pairings.repo import list_pairing_snapshots_async
from app.shared.time import as_utc as utc

SHARE_WINDOW = timedelta(hours=24)


async def load_pairings(current_user: Principal, session: AsyncSession) -> list[Pairing]:
    now = datetime.now(UTC)
    rows = await list_pairing_snapshots_async(
        session, current_user.id, current_user.is_youth, now
    )
    cutoff = now - SHARE_WINDOW
    result = []
    for row in rows:
        shared = None
        if row.timestamp is not None and row.park_name is not None:
            checked_in_at = utc(row.timestamp)
            if checked_in_at > cutoff:
                shared = SharedCheckIn(park_name=row.park_name, checked_in_at=checked_in_at)
        result.append(
            Pairing(
                skater_id=row.skater_id,
                status="linked"
                if row.confirmed
                else "pending"
                if row.guardian_id is not None
                else "invited",
                username=row.username,
                request_id=row.invite_digest
                if current_user.is_youth
                and row.guardian_id is not None
                and not row.confirmed
                else None,
                guardian_id=row.active_account_id
                if current_user.is_youth and row.confirmed
                else None,
                expires_at=utc(row.expires_at) if row.expires_at is not None else None,
                check_in=shared,
            )
        )
    return result
