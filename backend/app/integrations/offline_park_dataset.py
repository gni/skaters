"""Read-only validation of optional public skatepark data in reviewed MBTiles."""

from contextlib import closing
import json
import math
from pathlib import Path
import re
import sqlite3

from .offline_map_catalog import InvalidCatalog, Package

MAX_OFFLINE_PARKS = 2000
MAX_PARK_NAME_UNITS = 256
_MAX_PARK_NAME_BYTES = 1024
_FIELDS = frozenset({"id", "name", "latitude", "longitude", "country_code", "status"})
_COUNTRY_CODE = re.compile(r"[A-Z]{2}")


def _validate_row(row: tuple, package: Package, seen: set[int]) -> None:
    park_id, name, latitude, longitude, country_code, status = row
    west, south, east, north = package.bounds
    if type(park_id) is not int or not 1 <= park_id <= 2_147_483_647 or park_id in seen:
        raise InvalidCatalog("Invalid or duplicate offline skatepark identifier")
    if (
        not isinstance(name, str) or not name or name.strip() != name
        or name.startswith("\ufeff") or name.endswith("\ufeff")
        or len(name.encode("utf-16-le")) > MAX_PARK_NAME_UNITS * 2
        or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in name)
    ):
        raise InvalidCatalog("Invalid offline skatepark name")
    if (
        type(latitude) not in (int, float) or not math.isfinite(latitude)
        or not south <= latitude <= north
        or type(longitude) not in (int, float) or not math.isfinite(longitude)
        or not west <= longitude <= east
    ):
        raise InvalidCatalog("Offline skatepark is outside package bounds")
    if country_code is not None and (
        not isinstance(country_code, str) or _COUNTRY_CODE.fullmatch(country_code) is None
    ):
        raise InvalidCatalog("Invalid offline skatepark country code")
    if status != "verified":
        raise InvalidCatalog("Offline skatepark must be verified")
    seen.add(park_id)


MAX_PARK_EXPORT_BYTES = 4 * 1024 * 1024
_FIELD_ORDER = ('id', 'name', 'latitude', 'longitude', 'country_code', 'status')


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise InvalidCatalog('Duplicate offline skatepark property')
        result[key] = value
    return result


def _reject_constant(_: str) -> None:
    raise InvalidCatalog('Non-finite offline skatepark number')


def validate_park_export(body: bytes, package: Package) -> tuple[tuple, ...]:
    """Accept only the six explicitly public fields; never strip unexpected data."""
    if not 1 <= len(body) <= MAX_PARK_EXPORT_BYTES:
        raise InvalidCatalog('Invalid offline skatepark export size')
    try:
        records = json.loads(body.decode('utf-8'), object_pairs_hook=_unique_object, parse_constant=_reject_constant)
        if not isinstance(records, list) or len(records) > MAX_OFFLINE_PARKS:
            raise InvalidCatalog('Invalid offline skatepark export')
        seen: set[int] = set()
        rows = []
        for record in records:
            if not isinstance(record, dict) or set(record) != _FIELDS:
                raise InvalidCatalog('Unexpected offline skatepark properties')
            row = tuple(record[field] for field in _FIELD_ORDER)
            _validate_row(row, package, seen)
            rows.append(row)
        return tuple(sorted(rows, key=lambda row: row[0]))
    except InvalidCatalog:
        raise
    except (ValueError, RecursionError, OverflowError) as error:
        raise InvalidCatalog('Invalid offline skatepark export') from error


def _validate_table(connection: sqlite3.Connection, package: Package) -> int | None:
    tables = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE name = 'skaters_parks_v1' COLLATE NOCASE LIMIT 2"
    ).fetchall()
    if not tables:
        return None
    physical = connection.execute(
        "SELECT 1 FROM pragma_table_list WHERE schema = 'main' "
        "AND name = 'skaters_parks_v1' COLLATE BINARY AND type = 'table' LIMIT 2"
    ).fetchall()
    if len(tables) != 1 or len(physical) != 1:
        raise InvalidCatalog("Invalid offline skatepark table")
    columns = connection.execute(
        "SELECT CASE WHEN name COLLATE BINARY IN "
        "('id','name','latitude','longitude','country_code','status') AND hidden = 0 "
        "THEN name ELSE NULL END FROM pragma_table_xinfo('skaters_parks_v1') LIMIT 7"
    ).fetchall()
    if len(columns) != len(_FIELDS) or {row[0] for row in columns} != _FIELDS:
        raise InvalidCatalog("Unexpected offline skatepark columns")
    rows = connection.execute(
        "SELECT CASE WHEN typeof(id) = 'integer' THEN id END, "
        "CASE WHEN typeof(name) = 'text' AND length(CAST(name AS BLOB)) BETWEEN 1 AND ? THEN name END, "
        "CASE WHEN typeof(latitude) IN ('integer','real') THEN latitude END, "
        "CASE WHEN typeof(longitude) IN ('integer','real') THEN longitude END, "
        "CASE WHEN country_code IS NULL THEN NULL WHEN typeof(country_code) = 'text' "
        "AND length(CAST(country_code AS BLOB)) BETWEEN 2 AND 8 THEN country_code ELSE '' END, "
        "CASE WHEN typeof(status) = 'text' AND status = 'verified' COLLATE BINARY THEN 'verified' END "
        "FROM main.skaters_parks_v1 LIMIT ?",
        (_MAX_PARK_NAME_BYTES, MAX_OFFLINE_PARKS + 1),
    )
    seen: set[int] = set()
    for row in rows:
        if len(seen) >= MAX_OFFLINE_PARKS:
            raise InvalidCatalog("Too many offline skateparks")
        _validate_row(row, package, seen)
    return len(seen)


def validate_package_parks(path: Path, package: Package) -> int | None:
    """Validate a finalized package in an immutable operator-owned directory.

    Call only after size, checksum, sidecar and regular-file verification.
    None denotes an older tile-only package. Zero denotes an empty park table.
    This function never modifies the package or connects to application databases.
    """
    if not path.is_absolute():
        raise InvalidCatalog("Absolute package path required")
    budget = 5000

    def progress() -> int:
        nonlocal budget
        budget -= 1
        return int(budget <= 0)

    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as connection:
            connection.set_progress_handler(progress, 1000)
            connection.execute("PRAGMA trusted_schema = OFF")
            connection.execute("PRAGMA query_only = ON")
            return _validate_table(connection, package)
    except (sqlite3.Error, UnicodeError, OverflowError) as error:
        raise InvalidCatalog("Unable to validate offline skatepark dataset") from error
