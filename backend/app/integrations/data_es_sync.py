"""Import operator-supplied, normalized Data ES records without network access.

Input is UTF-8 JSON Lines, one normalized equipment record per line. This is
an explicit interchange format, not a claim about the ministry's raw export
schema. Operators must adapt their licensed source export to this format.
Dry-run is the default. No records are deleted or automatically merged.
"""

import argparse
import json
from collections import Counter
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from app.modules.skateparks.contracts import OfficialParkAttributes
from app.shared.contracts import CountryCode, Latitude, Longitude, ParkName, clean_name

MAX_RECORDS = 100_000
MAX_LINE_BYTES = 16_384
MAX_FILE_BYTES = 128 * 1024 * 1024
BATCH_SIZE = 200


class SourcePark(BaseModel):
    model_config = ConfigDict(extra='forbid')
    data_es_id: str = Field(strict=True, min_length=1, max_length=100)
    name: ParkName
    latitude: Latitude = Field(strict=True)
    longitude: Longitude = Field(strict=True)
    country_code: CountryCode = 'FR'
    official_attributes: OfficialParkAttributes | None = None

    @field_validator('data_es_id')
    @classmethod
    def validate_identifier(cls, value: str) -> str:
        if value != value.strip() or not value.isascii() or any(not (char.isalnum() or char in '-_.:') for char in value):
            raise ValueError('Invalid source identifier')
        return value

    @model_validator(mode='after')
    def validate_coordinates(self):
        if self.latitude == 0 and self.longitude == 0:
            raise ValueError('Missing source coordinates')
        return self

    @field_validator('name')
    @classmethod
    def validate_name(cls, value: str) -> str:
        name = clean_name(value)
        if not name:
            raise ValueError('Empty park name')
        return name


def unique_object(pairs: list[tuple]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate JSON object key')
        result[key] = value
    return result


def load_source(path: Path) -> list[SourcePark]:
    """Validate the entire input before any database mutation."""
    records: dict[str, SourcePark] = {}
    total_bytes = 0
    line_number = 0
    with path.open('rb') as source:
        while line := source.readline(MAX_LINE_BYTES + 1):
            line_number += 1
            total_bytes += len(line)
            if total_bytes > MAX_FILE_BYTES or len(line) > MAX_LINE_BYTES or line_number > MAX_RECORDS:
                raise ValueError('Source exceeds the import size limit')
            if not line.strip():
                continue
            try:
                value = json.loads(line.decode('utf-8'), object_pairs_hook=unique_object)
                record = SourcePark.model_validate(value)
            except (UnicodeError, ValueError, ValidationError, RecursionError):
                raise ValueError(f'Invalid source record at line {line_number}') from None
            previous = records.get(record.data_es_id)
            if previous is not None and previous != record:
                raise ValueError(f'Conflicting source identifier at line {line_number}')
            records[record.data_es_id] = record
    if not records:
        raise ValueError('Source contains no skateparks')
    return list(records.values())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='Local normalized UTF-8 JSON Lines dataset')
    parser.add_argument('--apply', action='store_true', help='Commit validated changes instead of previewing them')
    args = parser.parse_args()
    try:
        records = load_source(args.source)
    except (OSError, ValueError) as exc:
        parser.exit(2, f'Source validation failed: {exc if isinstance(exc, ValueError) else "Unable to read local dataset"}\n')
    import app.models  # Register all mapped tables before opening the import session.
    from app.modules.skateparks.public import sync_official_park_batch
    from app.schema_readiness import database_schema_ready
    from app.shared.db.session import SessionLocal, engine
    from sqlalchemy.exc import SQLAlchemyError

    totals = Counter()
    # Both modes execute identical persistence logic. Dry-run keeps staged
    # records visible to later batches, then rolls back the entire preview.
    # Apply commits each bounded batch, allowing an interrupted run to resume.
    try:
        with engine.connect() as connection:
            if not database_schema_ready(connection):
                raise SystemExit('Database migration required before import.')
        with SessionLocal() as session:
            try:
                for start in range(0, len(records), BATCH_SIZE):
                    totals.update(sync_official_park_batch(session, records[start:start + BATCH_SIZE]))
                    if args.apply:
                        session.commit()
                if not args.apply:
                    session.rollback()
            except Exception:
                session.rollback()
                raise
    except SQLAlchemyError:
        raise SystemExit('Import stopped. Earlier committed batches may remain in apply mode; review the database and rerun the same input.') from None
    print(json.dumps({'mode': 'apply' if args.apply else 'dry-run', 'records': len(records), **dict(sorted(totals.items()))}, sort_keys=True))


if __name__ == '__main__':
    main()
