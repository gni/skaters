import type { Skatepark } from '@/shared/api/contracts';
import { validatePark } from '@/shared/api/parkValidation';
import type { ParkRouteMode } from './api';
import { INTENT_FILTERS, type IntentFilter } from './spotDNA';

const KEY = 'skaters:map-navigation:v1';
const LOCATION_KEY = 'skaters:map-location-enabled:v1';
const PREFERENCES_KEY = 'skaters:map-preferences:v1';
const MAX_AGE = 12 * 60 * 60 * 1000;

export type NavigationIntent = {
  owner: string;
  destination: Skatepark;
  mode: ParkRouteMode;
  createdAt: number;
};

export function navigationOwner(userId?: number): string {
  return userId === undefined ? 'guest' : `account:${userId}`;
}

function publicDestination(value: unknown): Skatepark | null {
  try {
    const park = validatePark(value, 'verified');
    if (park.id > 2147483647) return null;
    const { id, name, latitude, longitude, country_code, status, listing_state } = park;
    return { id, name, latitude, longitude, country_code, status, listing_state };
  } catch { return null; }
}

export function readNavigationIntent(owner: string): NavigationIntent | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw || raw.length > 4096) return null;
    const value = JSON.parse(raw) as Partial<NavigationIntent>;
    const destination = publicDestination(value.destination);
    if (value.owner !== owner || !destination || destination.listing_state !== 'active' || (value.mode !== 'walking' && value.mode !== 'cycling') || typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) || value.createdAt > Date.now() || Date.now() - value.createdAt > MAX_AGE) return null;
    return { owner, destination, mode: value.mode, createdAt: value.createdAt };
  } catch { return null; }
}

export function rememberNavigation(owner: string, destination: Skatepark, mode: ParkRouteMode): void {
  const snapshot = publicDestination(destination);
  if (!snapshot || snapshot.listing_state !== 'active') return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ owner, destination: snapshot, mode, createdAt: Date.now() }));
  } catch { /* Navigation still works without storage. */ }
}

export function forgetNavigation(owner: string): void {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw && JSON.parse(raw)?.owner === owner) sessionStorage.removeItem(KEY);
  } catch { /* Storage is optional. */ }
}

export type MapPreferences = {
  mode: ParkRouteMode;
  intentFilters: IntentFilter[];
  desktopDirectoryCollapsed: boolean;
  publicPark: Skatepark | null;
};

export function readMapPreferences(owner: string): MapPreferences {
  const defaults: MapPreferences = { mode: 'walking', intentFilters: [], desktopDirectoryCollapsed: true, publicPark: null };
  try {
    const raw = sessionStorage.getItem(PREFERENCES_KEY);
    if (!raw || raw.length > 2048) return defaults;
    const value = JSON.parse(raw);
    if (value?.owner !== owner) return defaults;
    return {
      mode: value.mode === 'cycling' ? 'cycling' : 'walking',
      intentFilters: Array.isArray(value.intentFilters) ? INTENT_FILTERS.filter(filter => value.intentFilters.includes(filter)) : [],
      desktopDirectoryCollapsed: value.desktopDirectoryCollapsed !== false,
      publicPark: publicDestination(value.publicPark),
    };
  } catch { return defaults; }
}

export function rememberMapPreferences(owner: string, patch: Partial<MapPreferences>): void {
  try {
    sessionStorage.setItem(PREFERENCES_KEY, JSON.stringify({ ...readMapPreferences(owner), ...patch, owner }));
  } catch { /* Map preferences remain usable without storage. */ }
}

export function rememberPublicPark(owner: string, park: Skatepark): void {
  const snapshot = publicDestination(park);
  if (!snapshot) return;
  rememberMapPreferences(owner, { publicPark: snapshot });
}

export function clearOtherMapSessions(owner: string): void {
  try {
    const raw = sessionStorage.getItem(PREFERENCES_KEY);
    if (raw && JSON.parse(raw)?.owner !== owner) sessionStorage.removeItem(PREFERENCES_KEY);
  } catch { /* Storage is optional. */ }
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw && JSON.parse(raw)?.owner !== owner) sessionStorage.removeItem(KEY);
  } catch { /* Storage is optional. */ }
  try {
    if (sessionStorage.getItem(LOCATION_KEY) !== owner) sessionStorage.removeItem(LOCATION_KEY);
  } catch { /* Storage is optional. */ }
}
