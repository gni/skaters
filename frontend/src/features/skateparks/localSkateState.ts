import { useCallback, useRef, useState } from 'react';
import { accountDeletionRevision } from '@/shared/privacy/accountDeletion';
import type { Skatepark } from '@/shared/api/contracts';
import { validSkateCoordinate } from './skateMath';
import { validateOfficialAttributes } from './officialParkAttributes';

import { MAX_PUBLIC_SESSION_STOPS } from '@/shared/platform/native/deepLinks';

export const MAX_SESSION_STOPS = MAX_PUBLIC_SESSION_STOPS;
const MAX_LOCAL_PARKS = 3000;

type LocalPark = { park: Skatepark; saved: boolean; skatedOn: string | null };
export type LocalSkateState = { parks: Record<string, LocalPark>; session: number[] };
const empty = (): LocalSkateState => ({ parks: {}, session: [] });
const keyFor = (userId?: number) => `skaters:local-skate:v1:${userId ?? 'guest'}`;

export function validParkId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

function publicSnapshot(value: unknown): Skatepark | null {
  if (!value || typeof value !== 'object') return null;
  const park = value as Partial<Skatepark>;
  if (!validParkId(park.id) || park.status !== 'verified' || typeof park.name !== 'string' || !park.name.trim() || park.name.length > 256 ||
      /[\u0000-\u001f\u007f-\u009f]/.test(park.name) || typeof park.latitude !== 'number' || typeof park.longitude !== 'number' ||
      !validSkateCoordinate({ latitude: park.latitude, longitude: park.longitude }) ||
      (park.country_code !== null && (typeof park.country_code !== 'string' || !/^[A-Z]{2}$/.test(park.country_code)))) return null;
  const listingState = park.listing_state === undefined ? 'active' : park.listing_state;
  if (listingState !== 'active' && listingState !== 'closed' && listingState !== 'duplicate') return null;
  return { id: park.id, name: park.name, latitude: park.latitude, longitude: park.longitude, country_code: park.country_code, status: 'verified', listing_state: listingState, official_attributes: validateOfficialAttributes(park.official_attributes) };
}
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function todayLocal(): string {
  const date = new Date();
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function sessionIds(value: unknown): number[] {
  return Array.isArray(value) ? [...new Set(value.filter(validParkId))].slice(0, MAX_SESSION_STOPS) : [];
}
export function parseSessionIds(value: string | null): number[] {
  if (!value || value.length > 80) return [];
  return sessionIds(value.split(',').filter(id => /^[1-9]\d{0,9}$/.test(id)).map(Number));
}

function readState(userId?: number): LocalSkateState {
  try {
    const raw = localStorage.getItem(keyFor(userId));
    if (!raw || raw.length > 3000000) return empty();
    const value = JSON.parse(raw);
    const result = empty();
    result.session = sessionIds(value?.session);
    if (!value?.parks || typeof value.parks !== 'object') return result;
    for (const [key, item] of Object.entries(value.parks).slice(0, MAX_LOCAL_PARKS)) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Partial<LocalPark>;
      const park = publicSnapshot(entry.park);
      if (!park || String(park.id) !== key) continue;
      const saved = entry.saved === true;
      const skatedOn = validDate(entry.skatedOn) ? entry.skatedOn : null;
      if (saved || skatedOn || result.session.includes(park.id)) result.parks[key] = { park, saved, skatedOn };
    }
    return result;
  } catch { return empty(); }
}
function prune(state: LocalSkateState): LocalSkateState {
  const parks = { ...state.parks };
  for (const [id, entry] of Object.entries(parks)) {
    if (!entry.saved && !entry.skatedOn && !state.session.includes(entry.park.id)) delete parks[id];
  }
  return { parks, session: state.session };
}

/** Mount within the existing account/session-keyed MapWorkspace. */
export function useLocalSkateState(userId?: number) {
  const [state, setState] = useState(() => readState(userId));
  const current = useRef(state);
  const deletionRevision = useRef(userId === undefined ? 0 : accountDeletionRevision(userId));
  const [storageFailed, setStorageFailed] = useState(false);
  const [limitReached, setLimitReached] = useState(false);
  const commit = useCallback((update: (previous: LocalSkateState) => LocalSkateState) => {
    if (userId !== undefined && accountDeletionRevision(userId) !== deletionRevision.current) return false;
    const previous = current.current;
    const next = prune(update(previous));
    if (Object.keys(next.parks).length > MAX_LOCAL_PARKS) { setLimitReached(true); return false; }
    setLimitReached(false);
    current.current = next;
    setState(next);
    try {
      if (!next.session.length && !Object.keys(next.parks).length) localStorage.removeItem(keyFor(userId));
      else localStorage.setItem(keyFor(userId), JSON.stringify(next));
      setStorageFailed(false);
    } catch { setStorageFailed(true); }
    return true;
  }, [userId]);

  const toggleMark = useCallback((park: Skatepark, mark: 'saved' | 'skated') => {
    const snapshot = publicSnapshot(park);
    if (!snapshot) return false;
    return commit(previous => {
      const entry = previous.parks[park.id] ?? { park: snapshot, saved: false, skatedOn: null };
      const updated = { ...entry, park: snapshot };
      if (mark === 'saved') updated.saved = !entry.saved;
      else updated.skatedOn = entry.skatedOn ? null : todayLocal();
      return { ...previous, parks: { ...previous.parks, [park.id]: updated } };
    });
  }, [commit]);

  const setSaved = useCallback((park: Skatepark, saved: boolean) => {
    const snapshot = publicSnapshot(park);
    if (!snapshot) return false;
    if (Boolean(current.current.parks[park.id]?.saved) === saved) return true;
    return commit(previous => {
      const entry = previous.parks[park.id] ?? { park: snapshot, saved: false, skatedOn: null };
      return { ...previous, parks: { ...previous.parks, [park.id]: { ...entry, park: snapshot, saved } } };
    });
  }, [commit]);

  const toggleSession = useCallback((park: Skatepark) => {
    const snapshot = publicSnapshot(park);
    if (!snapshot) return false;
    if (!current.current.session.includes(park.id) && (snapshot.listing_state !== 'active' || current.current.session.length >= MAX_SESSION_STOPS)) return false;
    return commit(previous => {
      if (previous.session.includes(park.id)) return { ...previous, session: previous.session.filter(id => id !== park.id) };
      const entry = previous.parks[park.id] ?? { park: snapshot, saved: false, skatedOn: null };
      return { session: [...previous.session, park.id], parks: { ...previous.parks, [park.id]: { ...entry, park: snapshot } } };
    });
  }, [commit]);

  const setSession = useCallback((ids: readonly number[]) => commit(previous => ({ ...previous, session: sessionIds(ids) })), [commit]);
  const removeSessionStop = useCallback((id: number) => commit(previous => ({ ...previous, session: previous.session.filter(stop => stop !== id) })), [commit]);
  const moveSessionStop = useCallback((id: number, direction: -1 | 1) => commit(previous => {
    const session = [...previous.session];
    const index = session.indexOf(id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= session.length) return previous;
    [session[index], session[target]] = [session[target], session[index]];
    return { ...previous, session };
  }), [commit]);

  const rememberSessionParks = useCallback((parks: readonly Skatepark[]) => {
    const previous = current.current;
    const updates = { ...previous.parks };
    let changed = false;
    for (const park of parks) {
      if (!previous.session.includes(park.id)) continue;
      const snapshot = publicSnapshot(park);
      if (!snapshot) continue;
      const entry = updates[park.id];
      if (entry && entry.park.name === snapshot.name && entry.park.latitude === snapshot.latitude && entry.park.longitude === snapshot.longitude && entry.park.country_code === snapshot.country_code && entry.park.listing_state === snapshot.listing_state) continue;
      updates[park.id] = { park: snapshot, saved: entry?.saved ?? false, skatedOn: entry?.skatedOn ?? null };
      changed = true;
    }
    if (changed) commit(state => ({ ...state, parks: updates }));
  }, [commit]);

  return { state, storageFailed, limitReached, toggleMark, setSaved, toggleSession, setSession, removeSessionStop, moveSessionStop, rememberSessionParks,
    skatedCount: Object.values(state.parks).filter(entry => entry.skatedOn !== null).length };
}
