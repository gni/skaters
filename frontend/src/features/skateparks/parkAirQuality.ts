import type { Skatepark } from '@/shared/api/contracts';
import { getConnectivityHint } from '@/shared/platform';
import { retryAfterDelay } from '@/shared/api/retryAfter';
import { isAirQualityEnabled, subscribeAirQualityPreference } from '@/shared/privacy/airQualityPreference';
import { validSkateCoordinate } from './skateMath';

const ENDPOINT = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const TTL = 30 * 60 * 1000;
const MAX_ENTRIES = 24;
const TIMEOUT = 10000;

export type AirQuality = Readonly<{
  index: number;
  pm25: number | null;
  pm10: number | null;
  validAt: number;
}>;

type CacheEntry = { data: AirQuality; expiresAt: number };
const cache = new Map<string, CacheEntry>();
const pending = new Map<string, Promise<AirQuality | null>>();
const failedUntil = new Map<string, number>();
let rateLimitedUntil = 0;

if (typeof window !== 'undefined') subscribeAirQualityPreference(() => {
  cache.clear();
  failedUntil.clear();
});

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function finite(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function concentration(value: unknown): number | null {
  return finite(value, 0, 100000) ? value : null;
}

function parseAirQuality(value: unknown): AirQuality | null {
  const current = record(record(value)?.current);
  if (!current || !finite(current.european_aqi, 0, Number.MAX_SAFE_INTEGER) ||
      !finite(current.time, Date.now() / 1000 - 7200, Date.now() / 1000 + 900)) return null;
  return {
    index: current.european_aqi,
    pm25: concentration(current.pm2_5),
    pm10: concentration(current.pm10),
    validAt: current.time * 1000,
  };
}

export function airQualityBand(index: number): number {
  return index <= 20 ? 0 : index <= 40 ? 1 : index <= 60 ? 2 : index <= 80 ? 3 : index <= 100 ? 4 : 5;
}

function trim<T>(entries: Map<string, T>) {
  while (entries.size > MAX_ENTRIES) {
    const first = entries.keys().next();
    if (first.done) break;
    entries.delete(first.value);
  }
}

export function getParkAirQuality(park: Skatepark, owner?: number | null): Promise<AirQuality | null> {
  if (!isAirQualityEnabled(owner) || park.status !== 'verified' || !Number.isSafeInteger(park.id) || park.id < 1 || !validSkateCoordinate(park)) return Promise.resolve(null);
  const latitude = Number(park.latitude.toFixed(2)).toFixed(2);
  const longitude = Number(park.longitude.toFixed(2)).toFixed(2);
  const key = `${owner}:${latitude},${longitude}`;
  const now = Date.now();
  for (const [entryKey, entry] of cache) {
    if (entry.expiresAt <= now || entry.data.validAt < now - 7200000) cache.delete(entryKey);
  }
  for (const [entryKey, until] of failedUntil) if (until <= now) failedUntil.delete(entryKey);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now && cached.data.validAt >= now - 7200000) return Promise.resolve(cached.data);
  cache.delete(key);
  if (getConnectivityHint() === 'offline') return Promise.resolve(null);
  const existing = pending.get(key);
  if (existing) return existing;
  if (pending.size >= MAX_ENTRIES || now < rateLimitedUntil || now < (failedUntil.get(key) ?? 0)) return Promise.resolve(null);

  const request = (async () => {
    const controller = new AbortController();
    const unsubscribe = subscribeAirQualityPreference(() => controller.abort());
    const timer = window.setTimeout(() => controller.abort(), TIMEOUT);
    try {
      const query = new URLSearchParams({ latitude, longitude, current: 'european_aqi,pm2_5,pm10', timeformat: 'unixtime', timezone: 'GMT', forecast_days: '1' });
      const response = await fetch(`${ENDPOINT}?${query}`, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
      if (response.status === 429 || (response.status === 503 && response.headers.has('Retry-After'))) {
        rateLimitedUntil = Math.max(rateLimitedUntil, Date.now() + retryAfterDelay(response, TTL));
        return null;
      }
      if (!response.ok) throw new Error('Air quality unavailable');
      const data = parseAirQuality(await response.json());
      if (!data) throw new Error('Invalid air quality response');
      if (controller.signal.aborted || !isAirQualityEnabled(owner)) return null;
      cache.set(key, { data, expiresAt: Date.now() + TTL });
      trim(cache);
      return data;
    } catch {
      if (isAirQualityEnabled(owner)) {
        failedUntil.set(key, Date.now() + 60000);
        trim(failedUntil);
      }
      return null;
    } finally {
      window.clearTimeout(timer);
      unsubscribe();
    }
  })();
  pending.set(key, request);
  void request.finally(() => pending.delete(key));
  return request;
}
