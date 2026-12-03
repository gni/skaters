from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.modules.auth.public import (
    Principal, SessionIdentity, get_session_principal_async,
    require_recent_account_auth_async,
)
from app.modules.friends.public import export_account_relationships_async
from app.modules.guardians.public import export_account_pairings_async
from app.modules.location.public import export_account_shares_async
from app.modules.meetups.public import export_account_meetups_async
from app.modules.rides.public import export_account_rides_async, export_deleted_ride_keys_async
from app.modules.skateparks.public import export_account_park_data_async
from app.modules.users.contracts import PersonalDataExport
from app.modules.users.models import Profile, User
from app.shared.privacy_export import (
    ExportBudget, MAX_EXPORT_BYTES, encode_export, export_json, export_too_large,
)
from app.shared.security.rate_limit import auth_attempt_budget

_EXPORT_ATTEMPTS = auth_attempt_budget("users:personal-export", attempts=3, seconds=3600)


async def replace_peer_identifiers(session: AsyncSession, collections: list[list[dict]]) -> None:
    """Use public handles, not other accounts' internal identifiers or private profiles."""
    peer_ids = sorted({UUID(row["peer_uuid"]) for rows in collections for row in rows if row.get("peer_uuid")})
    handles: dict[str, str | None] = {}
    for offset in range(0, len(peer_ids), 500):
        rows = await session.execute(select(User.stable_id, Profile.username).join(
            Profile, Profile.user_id == User.id,
        ).where(User.stable_id.in_(peer_ids[offset:offset + 500])))
        handles.update((str(identity), username) for identity, username in rows)
    for rows in collections:
        for row in rows:
            row["peer_username"] = handles.get(row.pop("peer_uuid", None))


async def export_account(request: Request, principal: Principal, session: AsyncSession) -> Response:
    if principal.is_superuser:
        raise HTTPException(status_code=403, detail="Personal export unavailable")
    await require_recent_account_auth_async(request, principal, session)
    await run_in_threadpool(_EXPORT_ATTEMPTS.check, str(principal.stable_id))
    owner, identity = principal.id, principal.stable_id
    now = datetime.now(UTC)
    account = (await session.execute(select(
        User.stable_id, User.email, User.email_verified_at, User.is_youth, User.is_active,
        User.terms_version, User.terms_accepted_at,
    ).where(User.id == owner, User.stable_id == identity, User.is_active.is_(True)))).mappings().one_or_none()
    profile = (await session.execute(select(
        Profile.username, Profile.full_name, Profile.country_code, Profile.marker_emoji,
        Profile.skate_cred, Profile.level, Profile.check_in_cooldown_until,
    ).where(Profile.user_id == owner))).mappings().one_or_none()
    if account is None or profile is None:
        raise HTTPException(status_code=401, detail="Account unavailable")

    budget = ExportBudget()
    parks = await export_account_park_data_async(session, owner, identity, budget)
    rides = await export_account_rides_async(session, owner, identity, budget)
    deleted_ride_keys = await export_deleted_ride_keys_async(session, identity, budget)
    relationships = await export_account_relationships_async(session, owner, identity, budget)
    pairings = await export_account_pairings_async(session, owner, identity, budget)
    shares = await export_account_shares_async(session, owner, identity, now, budget)
    pins = await export_account_meetups_async(session, owner, identity, now, budget)
    await replace_peer_identifiers(session, [*relationships.values(), pairings, shares, pins])
    document = PersonalDataExport(
        schema_version=1,
        exported_at=now.isoformat(),
        account=encode_export(dict(account)),
        profile=encode_export(dict(profile)),
        **parks, **relationships,
        rides=rides, deleted_ride_keys=deleted_ride_keys,
        guardian_pairings=pairings, location_shares=shares, meetup_pins=pins,
    )
    content = await run_in_threadpool(export_json, document.model_dump(mode="json"))
    if len(content) > MAX_EXPORT_BYTES:
        raise export_too_large()

    # Do not return an export if the authenticated session disappeared during collection.
    session_id = getattr(request.state, "authenticated_session_id", None)
    current = await get_session_principal_async(SessionIdentity(owner, session_id), session) if session_id else None
    if current is None or current.stable_id != identity:
        raise HTTPException(status_code=401, detail="Account unavailable")
    await require_recent_account_auth_async(request, current, session)
    return Response(content, media_type="application/json", headers={
        "Cache-Control": "no-store, private",
        "Content-Disposition": f'attachment; filename="skaters-data-{now.date().isoformat()}.json"',
        "X-Content-Type-Options": "nosniff",
    })
