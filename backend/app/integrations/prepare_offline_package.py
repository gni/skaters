"""Prepare a new offline map package from reviewed operator-owned inputs.

This is an explicit offline file utility, not an HTTP endpoint or a database
migration. Inputs and their parent directories must be trusted and immutable
throughout preparation. The original raster map is never modified.
"""

import argparse
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
import stat
from tempfile import TemporaryDirectory

from .offline_map_catalog import InvalidCatalog, MAX_PACKAGE_BYTES, Package, parse_catalog
from .offline_park_dataset import MAX_PARK_EXPORT_BYTES, validate_package_parks, validate_park_export

_CHUNK_BYTES = 64 * 1024
_SCHEMA = Path(__file__).resolve().parents[3] / 'multiplatform/shared/maps/parks-v1.sql'


def _package(entry: dict) -> Package:
    body = json.dumps({'schemaVersion': 1, 'packages': [entry]}, allow_nan=False).encode('utf-8')
    return parse_catalog(body).packages[0]


def _require_no_sidecars(path: Path) -> None:
    for suffix in ('-wal', '-shm', '-journal'):
        if os.path.lexists(str(path) + suffix):
            raise InvalidCatalog('SQLite sidecars are not supported')


def _copy_raster(source: Path, destination: Path) -> None:
    _require_no_sidecars(source)
    with source.open('rb') as original, destination.open('xb') as output:
        info = os.fstat(original.fileno())
        if not stat.S_ISREG(info.st_mode) or not 4096 <= info.st_size <= MAX_PACKAGE_BYTES:
            raise InvalidCatalog('Invalid source package size')
        header = original.read(100)
        if len(header) != 100 or header[:16] != b'SQLite format 3\x00' or header[18:20] != b'\x01\x01':
            raise InvalidCatalog('Source must be a standalone SQLite database')
        output.write(header)
        remaining = info.st_size - len(header)
        while remaining:
            chunk = original.read(min(remaining, _CHUNK_BYTES))
            if not chunk:
                raise InvalidCatalog('Source package changed during copying')
            output.write(chunk)
            remaining -= len(chunk)
        if original.read(1):
            raise InvalidCatalog('Source package changed during copying')
    _require_no_sidecars(source)


def _validate_raster(connection: sqlite3.Connection) -> None:
    # The preparation utility intentionally accepts a narrower source profile
    # than the native readers. Reject unrelated tables and hidden columns.
    unexpected = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type IN ('view','trigger') "
        "OR (type = 'table' AND name COLLATE BINARY NOT IN ('metadata','tiles')) LIMIT 1"
    ).fetchone()
    if unexpected is not None:
        raise InvalidCatalog('Unexpected source map schema')
    for table, expected in (
        ('metadata', {'name', 'value'}),
        ('tiles', {'zoom_level', 'tile_column', 'tile_row', 'tile_data'}),
    ):
        physical = connection.execute(
            "SELECT 1 FROM pragma_table_list WHERE schema = 'main' AND name = ? COLLATE BINARY AND type = 'table' LIMIT 2",
            (table,),
        ).fetchall()
        if len(physical) != 1:
            raise InvalidCatalog('Missing physical source map table')
        columns = connection.execute(
            'SELECT name, hidden FROM pragma_table_xinfo(?) LIMIT 5', (table,)
        ).fetchall()
        if len(columns) != len(expected) or {name for name, hidden in columns if hidden == 0} != expected:
            raise InvalidCatalog('Unexpected source map columns')
    formats = connection.execute(
        "SELECT CASE WHEN typeof(value) = 'text' AND value = 'png' COLLATE BINARY "
        "THEN 'png' END FROM metadata WHERE name = 'format' COLLATE BINARY LIMIT 2"
    ).fetchall()
    if formats != [('png',)]:
        raise InvalidCatalog('Source map must contain raster PNG tiles')
    indexed = connection.execute(
        '''SELECT EXISTS(SELECT 1 FROM pragma_index_list('tiles') AS i
        WHERE i."unique" = 1 AND i.partial = 0
        AND (SELECT count(*) FROM pragma_index_info(i.name)) = 3
        AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 0 AND name = 'zoom_level')
        AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 1 AND name = 'tile_column')
        AND EXISTS(SELECT 1 FROM pragma_index_info(i.name) WHERE seqno = 2 AND name = 'tile_row'))'''
    ).fetchone()
    if indexed != (1,):
        raise InvalidCatalog('Missing unique source map tile index')


def _append_parks(path: Path, rows: tuple[tuple, ...]) -> None:
    with closing(sqlite3.connect(path.as_uri() + '?mode=rw', uri=True)) as connection:
        connection.execute('PRAGMA trusted_schema = OFF')
        page_size = connection.execute('PRAGMA page_size').fetchone()[0]
        if type(page_size) is not int or page_size not in (512, 1024, 2048, 4096, 8192, 16384, 32768, 65536):
            raise InvalidCatalog('Unsupported SQLite page size')
        maximum_pages = MAX_PACKAGE_BYTES // page_size
        if connection.execute('PRAGMA page_count').fetchone()[0] > maximum_pages:
            raise InvalidCatalog('Source package exceeds page limit')
        actual_limit = connection.execute(f'PRAGMA max_page_count = {maximum_pages}').fetchone()[0]
        if actual_limit != maximum_pages:
            raise InvalidCatalog('Unable to enforce package page limit')
        _validate_raster(connection)
        connection.executescript(_SCHEMA.read_text(encoding='utf-8'))
        with connection:
            connection.executemany(
                'INSERT INTO skaters_parks_v1(id,name,latitude,longitude,country_code,status) VALUES (?,?,?,?,?,?)', rows
            )
    _require_no_sidecars(path)


def _identity(path: Path) -> tuple[int, str]:
    digest = sha256()
    total = 0
    with path.open('rb') as source:
        while chunk := source.read(_CHUNK_BYTES):
            total += len(chunk)
            if total > MAX_PACKAGE_BYTES:
                raise InvalidCatalog('Prepared package exceeds size limit')
            digest.update(chunk)
    return total, digest.hexdigest()


def prepare(source: Path, export: Path, output: Path, metadata: dict) -> dict:
    if not all(path.is_absolute() for path in (source, export, output)):
        raise InvalidCatalog('Absolute input and output paths required')
    if output.suffix != '.mbtiles' or os.path.lexists(output):
        raise InvalidCatalog('A new MBTiles output path is required')
    if not source.is_file() or source.is_symlink() or not export.is_file() or export.is_symlink():
        raise InvalidCatalog('Regular reviewed input files required')
    entry = {**metadata, 'sizeBytes': 4096, 'sha256': '0' * 64}
    provisional = _package(entry)
    with export.open('rb') as data:
        rows = validate_park_export(data.read(MAX_PARK_EXPORT_BYTES + 1), provisional)
    with TemporaryDirectory(prefix='.skaters-prepare-', dir=output.parent) as directory:
        staged = Path(directory) / 'prepared.mbtiles'
        _copy_raster(source, staged)
        _append_parks(staged, rows)
        size, checksum = _identity(staged)
        entry.update(sizeBytes=size, sha256=checksum)
        package = _package(entry)
        if validate_package_parks(staged, package) != len(rows):
            raise InvalidCatalog('Prepared skatepark dataset does not match export')
        # Atomic no-overwrite publication within the output directory. If hard
        # links are unsupported, fail rather than risk replacing an existing file.
        os.link(staged, output)
    return entry


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--parks', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--id', required=True)
    parser.add_argument('--version', required=True, type=int)
    parser.add_argument('--name', required=True)
    parser.add_argument('--bounds', required=True, nargs=4, type=float, metavar=('WEST','SOUTH','EAST','NORTH'))
    parser.add_argument('--min-zoom', required=True, type=int)
    parser.add_argument('--max-zoom', required=True, type=int)
    args = parser.parse_args()
    try:
        result = prepare(args.source, args.parks, args.output, {
            'id': args.id, 'version': args.version, 'name': args.name,
            'bounds': args.bounds, 'minZoom': args.min_zoom, 'maxZoom': args.max_zoom,
        })
    except (ValueError, OSError, sqlite3.Error) as error:
        parser.exit(1, f'Package preparation failed: {error}\n')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
