import { setWeatherPreference } from './weatherPreference';
import { setAirQualityPreference } from './airQualityPreference';

// A revision invalidates queued writes from workspaces that existed before deletion.
const revisions = new Map<number, number>();
export function accountDeletionRevision(owner: number): number {
  return revisions.get(owner) ?? 0;
}

export function eraseAccountPreferences(owner: number): boolean {
  revisions.set(owner, accountDeletionRevision(owner) + 1);
  let success = true;
  for (const prefix of ['skaters:local-skate:v1:', 'skaters:park-draft:v1:', 'skaters:spot-dna:v1:']) {
    try { localStorage.removeItem(`${prefix}${owner}`); } catch { success = false; }
  }
  if (!setWeatherPreference(owner, false)) success = false;
  if (!setAirQualityPreference(owner, false)) success = false;
  for (const key of ['skaters:map-navigation:v1', 'skaters:map-preferences:v1', 'skaters:meetup-dismissals:v1', 'skaters:live-location-resume:v2']) {
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) continue;
      const stored = JSON.parse(raw);
      if (stored?.owner === `account:${owner}` || stored?.userId === owner) sessionStorage.removeItem(key);
    } catch { success = false; }
  }
  try {
    const key = 'skaters:map-location-enabled:v1';
    if (sessionStorage.getItem(key) === `account:${owner}`) sessionStorage.removeItem(key);
  } catch { success = false; }
  return success;
}

type DeletionNotice = 'deleted' | 'cleanup-failed';
let notice: DeletionNotice | null = null;
const listeners = new Set<() => void>();
export function getAccountDeletionNotice() { return notice; }
export function subscribeAccountDeletionNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function showAccountDeletionNotice(value: DeletionNotice | null): void {
  notice = value;
  for (const listener of listeners) listener();
}
export function dismissAccountDeletionNotice(): void { showAccountDeletionNotice(null); }
