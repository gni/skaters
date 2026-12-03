export const MAX_OFFLINE_PACKAGE_BYTES = 256 * 1024 * 1024;
export const MAX_OFFLINE_STORAGE_BYTES = 512 * 1024 * 1024;
export const MAX_OFFLINE_CATALOG_ENTRIES = 128;
export const MAX_MERCATOR_LATITUDE = 85.0511287798066;

export type OfflineMapBounds = readonly [west: number, south: number, east: number, north: number];

export interface OfflineMapPackage {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly bounds: OfflineMapBounds;
  readonly minZoom: number;
  readonly maxZoom: number;
}

export interface OfflineMapCatalog {
  readonly schemaVersion: 1;
  readonly packages: readonly OfflineMapPackage[];
}

function invalid(): never {
  throw new Error('Invalid offline map catalog');
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const source = value as Record<string, unknown>;
  if (Object.keys(source).length !== keys.length || keys.some(key => !Object.hasOwn(source, key))) return invalid();
  return source;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}

function coordinate(value: unknown, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > maximum) return invalid();
  return value;
}

export function validateOfflineMapPackage(value: unknown): OfflineMapPackage {
  const source = record(value, ['id', 'version', 'name', 'sizeBytes', 'sha256', 'bounds', 'minZoom', 'maxZoom']);
  const { id, name, sha256 } = source;
  if (typeof id !== 'string' || id.length < 1 || id.length > 64 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(id) || /[^a-z0-9-]/.test(id)) return invalid();
  // Match the distribution service's portable filesystem identifier policy.
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id)) return invalid();
  if (typeof name !== 'string' || name.trim() !== name || name.length < 1 || name.length > 120 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return invalid();
  if (typeof sha256 !== 'string' || sha256.length !== 64 || !/^[0-9a-f]{64}$/.test(sha256)) return invalid();
  const version = integer(source.version, 1, 2147483647);
  const sizeBytes = integer(source.sizeBytes, 4096, MAX_OFFLINE_PACKAGE_BYTES);
  const minZoom = integer(source.minZoom, 0, 19);
  const maxZoom = integer(source.maxZoom, minZoom, 19);
  if (!Array.isArray(source.bounds) || source.bounds.length !== 4) return invalid();
  const west = coordinate(source.bounds[0], 180);
  const south = coordinate(source.bounds[1], MAX_MERCATOR_LATITUDE);
  const east = coordinate(source.bounds[2], 180);
  const north = coordinate(source.bounds[3], MAX_MERCATOR_LATITUDE);
  // Version 1 accepts only non-wrapping regional bounds.
  if (west >= east || south >= north) return invalid();
  const bounds: OfflineMapBounds = Object.freeze([west, south, east, north] as const);
  return Object.freeze({ id, name, sha256, version, sizeBytes, minZoom, maxZoom, bounds });
}

export function validateOfflineMapCatalog(value: unknown): OfflineMapCatalog {
  const source = record(value, ['schemaVersion', 'packages']);
  if (source.schemaVersion !== 1 || !Array.isArray(source.packages) || source.packages.length > MAX_OFFLINE_CATALOG_ENTRIES) return invalid();
  const ids = new Set<string>();
  const packages = source.packages.map(value => {
    const entry = validateOfflineMapPackage(value);
    if (ids.has(entry.id)) return invalid();
    ids.add(entry.id);
    return entry;
  });
  return Object.freeze({ schemaVersion: 1, packages: Object.freeze(packages) });
}

/** MBTiles stores TMS rows, while Leaflet requests XYZ coordinates. */
export function xyzToTmsRow(z: number, x: number, y: number): number {
  const zoom = integer(z, 0, 19);
  const maximum = 2 ** zoom - 1;
  integer(x, 0, maximum);
  return maximum - integer(y, 0, maximum);
}
