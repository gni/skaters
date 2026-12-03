import { useSyncExternalStore } from 'react';
import { isNativePlatformRuntime } from '@/shared/platform';

const PREFIX = 'skaters:air-quality-opt-in:v1:';
const CHANGE_EVENT = 'skaters:air-quality-preference-change';
const revoked = new Set<number>();

export function airQualityAvailable(): boolean {
  const configured = import.meta.env.VITE_OPEN_METEO_AIR_QUALITY_ENABLED;
  return !isNativePlatformRuntime() && (configured === undefined || configured === 'true');
}

export function isAirQualityEnabled(owner?: number | null): boolean {
  if (!airQualityAvailable() || owner == null || !Number.isSafeInteger(owner) || owner < 1 || revoked.has(owner)) return false;
  try { return localStorage.getItem(`${PREFIX}${owner}`) === 'enabled'; } catch { return false; }
}

export function subscribeAirQualityPreference(listener: () => void): () => void {
  const storage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) listener();
  };
  window.addEventListener('storage', storage);
  window.addEventListener(CHANGE_EVENT, listener);
  return () => {
    window.removeEventListener('storage', storage);
    window.removeEventListener(CHANGE_EVENT, listener);
  };
}

export function setAirQualityPreference(owner: number, enabled: boolean): boolean {
  if (!Number.isSafeInteger(owner) || owner < 1 || (enabled && !airQualityAvailable())) return false;
  if (!enabled) revoked.add(owner);
  try {
    if (enabled) {
      localStorage.setItem(`${PREFIX}${owner}`, 'enabled');
      revoked.delete(owner);
    } else {
      localStorage.removeItem(`${PREFIX}${owner}`);
    }
    return true;
  } catch {
    return false;
  } finally {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}

export function useAirQualityPreference(owner?: number | null): boolean {
  return useSyncExternalStore(subscribeAirQualityPreference, () => isAirQualityEnabled(owner), () => false);
}
