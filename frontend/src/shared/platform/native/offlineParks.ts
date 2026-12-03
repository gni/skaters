import type { OfflineMapPackage } from './offlineMaps';

export const MAX_OFFLINE_PARKS = 2000;
export const MAX_OFFLINE_PARK_NAME_LENGTH = 256;

export interface OfflinePark {
  readonly id: number;
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly country_code: string | null;
  readonly status: 'verified';
}

function invalid(): never {
  throw new Error('Invalid offline skatepark dataset');
}

/** Null indicates a legacy tile-only package. An empty array indicates a present but empty dataset. */
export function validateOfflineParks(value: unknown, entry: OfflineMapPackage): readonly OfflinePark[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length > MAX_OFFLINE_PARKS) return invalid();
  const [west, south, east, north] = entry.bounds;
  const ids = new Set<number>();
  const keys = ['id', 'name', 'latitude', 'longitude', 'country_code', 'status'];
  const parks = value.map((item: unknown): OfflinePark => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return invalid();
    const source = item as Record<string, unknown>;
    if (Object.keys(source).length !== keys.length || keys.some(key => !Object.hasOwn(source, key))) return invalid();
    const { id, name, latitude, longitude, country_code, status } = source;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id > 2147483647 || ids.has(id)) return invalid();
    if (typeof name !== 'string' || name.length < 1 || name.length > MAX_OFFLINE_PARK_NAME_LENGTH || name.trim() !== name || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return invalid();
    if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < south || latitude > north) return invalid();
    if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < west || longitude > east) return invalid();
    if (country_code !== null && (typeof country_code !== 'string' || country_code.length !== 2 || !/^[A-Z]{2}$/.test(country_code))) return invalid();
    if (status !== 'verified') return invalid();
    ids.add(id);
    return Object.freeze({ id, name, latitude, longitude, country_code, status });
  });
  return Object.freeze(parks);
}
