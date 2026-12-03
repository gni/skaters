"""Conservative synchronization of operator-reviewed official skatepark data."""

from collections import Counter
from math import cos, radians
from typing import Protocol

from sqlalchemy import func, or_, select, text, update
from sqlalchemy.orm import Session

from app.modules.skateparks.contracts import OfficialParkAttributes
from app.modules.skateparks.geo import distance_km
from app.modules.skateparks.models import Skatepark, SkateparkStatus
from app.shared.search_text import normalize_search_text


class SourceRecord(Protocol):
    data_es_id: str
    name: str
    latitude: float
    longitude: float
    country_code: str
    official_attributes: OfficialParkAttributes | None


MAX_BATCH_SIZE = 200


def acquire_import_lock(session: Session) -> None:
    dialect = session.get_bind().dialect.name
    if dialect == 'postgresql':
        session.execute(text("SET LOCAL lock_timeout = '5s'"))
        session.scalar(select(func.pg_advisory_xact_lock(6001962758597263698)))
    elif dialect == 'sqlite':
        # Acquire the writer lock before checking any candidate records.
        session.execute(update(Skatepark).where(Skatepark.id == -1).values(manual_metadata=Skatepark.manual_metadata))
    else:
        raise ValueError('Unsupported import database')


def nearby_candidates(session: Session, source: SourceRecord) -> list[Skatepark]:
    margin = 0.001
    lat, lon = source.latitude, source.longitude
    longitude_margin = margin / max(cos(radians(min(90.0, abs(lat) + margin))), 1e-6)
    statement = select(Skatepark).where(Skatepark.latitude.between(max(-90, lat - margin), min(90, lat + margin)))
    if longitude_margin < 180:
        west, east = lon - longitude_margin, lon + longitude_margin
        if west < -180:
            statement = statement.where(or_(Skatepark.longitude >= west + 360, Skatepark.longitude <= east))
        elif east > 180:
            statement = statement.where(or_(Skatepark.longitude >= west, Skatepark.longitude <= east - 360))
        else:
            statement = statement.where(Skatepark.longitude.between(west, east))
    candidates = []
    for park in session.scalars(statement):
        distance = distance_km(lat, lon, park.latitude, park.longitude)
        same_name = normalize_search_text(park.name) == normalize_search_text(source.name)
        if distance <= 0.02 or (same_name and distance <= 0.1):
            candidates.append(park)
    return candidates


def sync_official_park_batch(session: Session, records: list[SourceRecord]) -> Counter:
    """Stage one bounded batch; the caller decides whether to commit or roll back.

    Never merge identities, overwrite existing core metadata, promote pending
    submissions, reopen disabled listings, or infer closures from missing rows.
    Unmatched proximity conflicts require operator review rather than guessing.
    """
    if not 1 <= len(records) <= MAX_BATCH_SIZE:
        raise ValueError('Invalid source batch size')
    acquire_import_lock(session)
    counts = Counter()
    for source in records:
        attributes = source.official_attributes
        existing = session.scalar(select(Skatepark).where(Skatepark.data_es_id == source.data_es_id))
        if existing is not None:
            if existing.status != SkateparkStatus.verified:
                counts['pending_review'] += 1
                continue
            if attributes is None:
                counts['unchanged'] += 1
                continue
            previous = OfficialParkAttributes.model_validate(existing.official_attributes or {})
            old_date, new_date = previous.source_updated_on, attributes.source_updated_on
            if old_date is not None and (new_date is None or new_date < old_date):
                counts['older_source_skipped'] += 1
                continue
            # Missing source values are not proof that equipment was removed.
            merged = previous.model_dump(mode='json', exclude_none=True)
            incoming = attributes.model_dump(mode='json', exclude_none=True)
            if old_date is not None and new_date == old_date and any(key in merged and merged[key] != value for key, value in incoming.items()):
                counts['conflicting_source_review'] += 1
                continue
            merged.update(incoming)
            merged = OfficialParkAttributes.model_validate(merged).model_dump(mode='json', exclude_none=True)
            if merged != existing.official_attributes:
                existing.official_attributes = merged
                counts['attributes_updated'] += 1
            else:
                counts['unchanged'] += 1
            if attributes.installation_out_of_service is True:
                counts['closure_review'] += 1
            session.flush()
            continue
        if attributes is not None and attributes.installation_out_of_service is True:
            counts['closure_review'] += 1
            continue
        candidates = nearby_candidates(session, source)
        if candidates:
            # Even a single nearby park might be a separate installation or a
            # manually relocated listing. Only stable source IDs authorize an
            # update. Keep all existing IDs and ask the operator to resolve it.
            counts['ambiguous_match' if len(candidates) > 1 else 'proximity_review'] += 1
            continue
        session.add(Skatepark(
            data_es_id=source.data_es_id, name=source.name,
            latitude=source.latitude, longitude=source.longitude,
            country_code=source.country_code, status=SkateparkStatus.verified,
            listing_state='active', manual_metadata=False,
            official_attributes=attributes.model_dump(mode='json', exclude_none=True) if attributes is not None else None,
            created_by_user_id=None, created_by_user_uuid=None,
        ))
        session.flush()
        counts['inserted'] += 1
    return counts
