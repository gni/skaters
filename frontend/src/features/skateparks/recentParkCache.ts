import type { ParkBounds, Skatepark } from '@/shared/api/contracts';
import { validateOfficialAttributes } from './officialParkAttributes';

const DATABASE = 'skaters-recent-public-parks';
const STORE = 'areas';
const STORAGE_KEY = 'recent';
const MAX_AREAS = 6;
const MAX_PARKS = 500;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

type Snapshot = { key: string; savedAt: number; parks: Skatepark[] };

function areaKey(bounds: ParkBounds): string {
  return JSON.stringify([bounds.west, bounds.south, bounds.east, bounds.north]);
}

function validatePark(value: unknown): Skatepark | null {
  if (!value || typeof value !== 'object') return null;
  const { id, name, latitude, longitude, country_code, status } = value as Record<string, unknown>;
  if (status !== 'verified' || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id > 2147483647) return null;
  if (typeof name !== 'string' || !name.trim() || name.length > 256 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return null;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90) return null;
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return null;
  if (country_code !== null && (typeof country_code !== 'string' || !/^[A-Z]{2}$/.test(country_code))) return null;
  const rawListingState = (value as Record<string, unknown>).listing_state;
  const listingState = rawListingState === undefined ? 'active' : rawListingState;
  if (listingState !== 'active' && listingState !== 'closed' && listingState !== 'duplicate') return null;
  return { id, name, latitude, longitude, country_code, status: 'verified', listing_state: listingState, official_attributes: validateOfficialAttributes((value as Record<string, unknown>).official_attributes) };
}

function validateParks(value: unknown): Skatepark[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<number>();
  const result: Skatepark[] = [];
  for (const item of value.slice(0, MAX_PARKS)) {
    const park = validatePark(item);
    if (!park || ids.has(park.id)) continue;
    ids.add(park.id);
    result.push(park);
  }
  return result;
}

function readSnapshots(value: unknown): Snapshot[] {
  if (!Array.isArray(value)) return [];
  const now = Date.now();
  const snapshots: Snapshot[] = [];
  for (const item of value.slice(0, MAX_AREAS)) {
    if (!item || typeof item !== 'object') continue;
    const { key, savedAt, parks } = item as Record<string, unknown>;
    if (typeof key !== 'string' || key.length > 160 || typeof savedAt !== 'number' || !Number.isFinite(savedAt) || savedAt > now || now - savedAt > MAX_AGE || !Array.isArray(parks)) continue;
    snapshots.push({ key, savedAt, parks: validateParks(parks) });
  }
  return snapshots.sort((a, b) => b.savedAt - a.savedAt);
}

function inArea(park: Skatepark, bounds: ParkBounds): boolean {
  if (park.latitude < bounds.south || park.latitude > bounds.north) return false;
  return bounds.west <= bounds.east
    ? park.longitude >= bounds.west && park.longitude <= bounds.east
    : park.longitude >= bounds.west || park.longitude <= bounds.east;
}

function openDatabase(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    try {
      const request = indexedDB.open(DATABASE, 1);
      let abandoned = false;
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onblocked = () => { abandoned = true; resolve(null); };
      request.onerror = () => resolve(null);
      request.onsuccess = () => {
        const database = request.result;
        if (abandoned) { database.close(); return; }
        database.onversionchange = () => database.close();
        resolve(database);
      };
    } catch { resolve(null); }
  });
}

export async function readRecentParkArea(bounds: ParkBounds): Promise<Skatepark[]> {
  const database = await openDatabase();
  if (!database) return [];
  try {
    const snapshots = await new Promise<Snapshot[]>(resolve => {
      const transaction = database.transaction(STORE, 'readonly');
      const request = transaction.objectStore(STORE).get(STORAGE_KEY);
      request.onsuccess = () => resolve(readSnapshots(request.result));
      request.onerror = () => resolve([]);
      transaction.onabort = () => resolve([]);
    });
    const exact = snapshots.find(snapshot => snapshot.key === areaKey(bounds));
    if (exact) return exact.parks.filter(park => inArea(park, bounds));
    for (const snapshot of snapshots) {
      const matching = snapshot.parks.filter(park => inArea(park, bounds));
      if (matching.length) return matching;
    }
    return [];
  } catch { return []; }
  finally { database.close(); }
}

// Offline startup may read the same validated, expiring public catalogue
// without restoring an account or exposing any account-specific state.
export async function readRecentPublicParks(): Promise<Skatepark[]> {
  const database = await openDatabase();
  if (!database) return [];
  try {
    const snapshots = await new Promise<Snapshot[]>(resolve => {
      const transaction = database.transaction(STORE, 'readonly');
      const request = transaction.objectStore(STORE).get(STORAGE_KEY);
      request.onsuccess = () => resolve(readSnapshots(request.result));
      request.onerror = () => resolve([]);
      transaction.onabort = () => resolve([]);
    });
    const parks = new Map<number, Skatepark>();
    for (const snapshot of snapshots) {
      for (const park of snapshot.parks) {
        if (!parks.has(park.id) && parks.size < MAX_PARKS) parks.set(park.id, park);
      }
    }
    return [...parks.values()];
  } catch { return []; }
  finally { database.close(); }
}

export async function saveRecentParkArea(bounds: ParkBounds, parks: readonly Skatepark[]): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  try {
    const key = areaKey(bounds);
    const snapshot: Snapshot = { key, savedAt: Date.now(), parks: validateParks(parks).filter(park => inArea(park, bounds)) };
    await new Promise<void>(resolve => {
      const transaction = database.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      const request = store.get(STORAGE_KEY);
      request.onsuccess = () => {
        const previous = readSnapshots(request.result).filter(area => area.key !== key);
        store.put([snapshot, ...previous].slice(0, MAX_AREAS), STORAGE_KEY);
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => resolve();
    });
  } catch { /* Storage failure must never prevent map discovery. */ }
  finally { database.close(); }
}
