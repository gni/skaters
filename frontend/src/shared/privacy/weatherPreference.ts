import { useSyncExternalStore } from 'react';
import { isNativePlatformRuntime } from '@/shared/platform';

const PREFIX = 'skaters:weather-opt-in:v1:';
const CHANGE_EVENT = 'skaters:weather-preference-change';
const WEATHER_CACHE_KEY = 'skaters:public-park-weather:v1';
const revoked = new Set<number>();

export function weatherAvailable(): boolean {
  const enabled = import.meta.env.VITE_OPEN_METEO_ENABLED === 'true' || (import.meta.env.DEV && import.meta.env.VITE_OPEN_METEO_ENABLED !== 'false');
  return enabled && !isNativePlatformRuntime();
}

export function isWeatherEnabled(owner?: number | null): boolean {
  if (!weatherAvailable() || owner == null || !Number.isSafeInteger(owner) || owner < 1 || revoked.has(owner)) return false;
  try { return localStorage.getItem(`${PREFIX}${owner}`) === 'enabled'; } catch { return false; }
}

export function subscribeWeatherPreference(listener: () => void): () => void {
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

export function setWeatherPreference(owner: number, enabled: boolean): boolean {
  if (!Number.isSafeInteger(owner) || owner < 1 || (enabled && !weatherAvailable())) return false;
  if (!enabled) revoked.add(owner);
  try {
    if (enabled) {
      localStorage.setItem(`${PREFIX}${owner}`, 'enabled');
      revoked.delete(owner);
    } else {
      localStorage.removeItem(`${PREFIX}${owner}`);
      localStorage.removeItem(WEATHER_CACHE_KEY);
    }
    return true;
  } catch {
    return false;
  } finally {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}

export function useWeatherPreference(owner?: number | null): boolean {
  return useSyncExternalStore(subscribeWeatherPreference, () => isWeatherEnabled(owner), () => false);
}
