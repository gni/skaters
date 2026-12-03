"""Validation of operator-published, versioned offline map catalogs."""

from dataclasses import dataclass
import json
import math
import re

MAX_CATALOG_BYTES = 128 * 1024
MAX_PACKAGE_BYTES = 256 * 1024 * 1024
MAX_ENTRIES = 128
MAX_VERSION = 2_147_483_647
MAX_LATITUDE = 85.0511287798066

_REGION = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?")
_DIGEST = re.compile(r"[0-9a-f]{64}")
_RESERVED = frozenset({"con", "prn", "aux", "nul"} | {
    f"{prefix}{number}" for prefix in ("com", "lpt") for number in range(1, 10)
})
_FIELDS = {"id", "version", "name", "sizeBytes", "sha256", "bounds", "minZoom", "maxZoom"}


class InvalidCatalog(ValueError):
    pass


def valid_region_id(value: object) -> bool:
    return isinstance(value, str) and _REGION.fullmatch(value) is not None and value not in _RESERVED


def parse_version(value: str) -> int:
    if re.fullmatch(r"[1-9][0-9]{0,9}", value) is None:
        raise InvalidCatalog("Invalid package version")
    version = int(value)
    if version > MAX_VERSION:
        raise InvalidCatalog("Invalid package version")
    return version


def _integer(value: object, minimum: int, maximum: int) -> int:
    if type(value) is not int or not minimum <= value <= maximum:
        raise InvalidCatalog("Invalid integer field")
    return value


def _coordinate(value: object, maximum: float) -> float:
    if type(value) not in (int, float) or not -maximum <= value <= maximum or not math.isfinite(value):
        raise InvalidCatalog("Invalid map coordinate")
    return float(value)


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise InvalidCatalog("Duplicate catalog property")
        result[key] = value
    return result


def _invalid_constant(_: str) -> None:
    raise InvalidCatalog("Non-finite catalog number")


@dataclass(frozen=True, slots=True)
class Package:
    id: str
    version: int
    size_bytes: int
    sha256: str
    bounds: tuple[float, float, float, float]

    @property
    def file_parts(self) -> tuple[str, str, str]:
        return ("packages", self.id, f"{self.version}.mbtiles")


@dataclass(frozen=True, slots=True)
class Catalog:
    body: bytes
    packages: tuple[Package, ...]

    def find(self, region_id: str, version: int) -> Package | None:
        return next((entry for entry in self.packages if entry.id == region_id and entry.version == version), None)


def _package(value: object) -> Package:
    if not isinstance(value, dict) or set(value) != _FIELDS:
        raise InvalidCatalog("Invalid package fields")
    region_id = value["id"]
    name = value["name"]
    digest = value["sha256"]
    if not valid_region_id(region_id):
        raise InvalidCatalog("Invalid package identifier")
    if not isinstance(name, str) or not name or name.strip() != name:
        raise InvalidCatalog("Invalid package name")
    if len(name.encode("utf-16-le")) > 240 or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in name):
        raise InvalidCatalog("Invalid package name")
    if not isinstance(digest, str) or _DIGEST.fullmatch(digest) is None:
        raise InvalidCatalog("Invalid package digest")
    version = _integer(value["version"], 1, MAX_VERSION)
    size = _integer(value["sizeBytes"], 4096, MAX_PACKAGE_BYTES)
    minimum_zoom = _integer(value["minZoom"], 0, 19)
    _integer(value["maxZoom"], minimum_zoom, 19)
    bounds = value["bounds"]
    if not isinstance(bounds, list) or len(bounds) != 4:
        raise InvalidCatalog("Invalid map bounds")
    west, south, east, north = (_coordinate(item, 180 if index % 2 == 0 else MAX_LATITUDE) for index, item in enumerate(bounds))
    if west >= east or south >= north:
        raise InvalidCatalog("Invalid map bounds")
    return Package(region_id, version, size, digest, (west, south, east, north))


def parse_catalog(body: bytes) -> Catalog:
    if not 1 <= len(body) <= MAX_CATALOG_BYTES:
        raise InvalidCatalog("Invalid catalog size")
    try:
        root = json.loads(body.decode("utf-8"), object_pairs_hook=_unique_object, parse_constant=_invalid_constant)
        if not isinstance(root, dict) or set(root) != {"schemaVersion", "packages"}:
            raise InvalidCatalog("Invalid catalog fields")
        _integer(root["schemaVersion"], 1, 1)
        entries = root["packages"]
        if not isinstance(entries, list) or len(entries) > MAX_ENTRIES:
            raise InvalidCatalog("Invalid catalog entries")
        packages = tuple(_package(entry) for entry in entries)
        if len({entry.id for entry in packages}) != len(packages):
            raise InvalidCatalog("Duplicate region identifier")
        return Catalog(body, packages)
    except InvalidCatalog:
        raise
    except (ValueError, RecursionError, OverflowError) as error:
        raise InvalidCatalog("Invalid map catalog") from error
