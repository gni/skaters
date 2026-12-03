import type { Skatepark } from '@/shared/api/contracts';
import { getConnectivityHint, isNativePlatformRuntime } from '@/shared/platform';
import { retryAfterDelay } from '@/shared/api/retryAfter';
import { validSkateCoordinate } from './skateMath';
import { isWeatherEnabled, subscribeWeatherPreference } from '@/shared/privacy/weatherPreference';

const ENDPOINT = 'https://api.open-meteo.com/v1/forecast';
const CACHE_KEY = 'skaters:public-park-weather:v1';
const TTL = 30 * 60 * 1000;
const MAX_CELLS = 24;
const TIMEOUT = 10000;

export type ConcreteStatus = 'protected' | 'raining' | 'wet' | 'drying' | 'dry' | 'damp' | 'ice' | 'unknown';
export type SkateWeather = Readonly<{
  temperature: number;
  windSpeed: number;
  precipitation: number;
  weatherCode: number;
  recentRain: number | null;
  dayRain: number | null;
  humidity: number | null;
  dewPoint: number | null;
  solarRadiation: number | null;
  validAt: number;
}>;
type CachedWeather = { cell: string; savedAt: number; weather: SkateWeather };
const memory = new Map<string, CachedWeather>();
const inFlight = new Map<string, Promise<SkateWeather | null>>();
const failedUntil = new Map<string, number>();
let rateLimitedUntil = 0;

// Preference changes invalidate cached weather, including changes in another tab.
if (typeof window !== 'undefined') subscribeWeatherPreference(() => {
  memory.clear();
  failedUntil.clear();
});

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function finite(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}
function validateWeather(value: unknown): SkateWeather | null {
  const data = record(value);
  if (!data) return null;
  const { temperature, windSpeed, precipitation, weatherCode, recentRain, dayRain, humidity, dewPoint, solarRadiation, validAt } = data;
  if (!finite(temperature, -100, 70) || !finite(windSpeed, 0, 500) || !finite(precipitation, 0, 1000) ||
      !finite(weatherCode, 0, 99) || !Number.isInteger(weatherCode) ||
      !(recentRain === null || finite(recentRain, 0, 3000)) ||
      !(dayRain === null || finite(dayRain, 0, 24000)) ||
      !(humidity === null || finite(humidity, 0, 100)) ||
      !(dewPoint === null || finite(dewPoint, -100, 70)) ||
      !(solarRadiation === null || finite(solarRadiation, 0, 1500)) ||
      !finite(validAt, Date.now() - 90 * 60 * 1000, Date.now() + 15 * 60 * 1000)) return null;
  return { temperature, windSpeed, precipitation, weatherCode, recentRain, dayRain, humidity, dewPoint, solarRadiation, validAt };
}

function publicParkCell(park: Skatepark): string | null {
  if (park.status !== 'verified' || !Number.isSafeInteger(park.id) || park.id < 1 || !validSkateCoordinate(park)) return null;
  const latitude = Number(park.latitude.toFixed(2)).toFixed(2);
  const longitude = Number(park.longitude.toFixed(2)).toFixed(2);
  return `${latitude},${longitude}`;
}

function fresh(entry: CachedWeather, now = Date.now()): boolean {
  return entry.savedAt <= now && now - entry.savedAt < TTL &&
    entry.weather.validAt >= now - 90 * 60 * 1000;
}
function trimMemory() {
  const entries = [...memory.values()].filter(entry => fresh(entry)).sort((a, b) => b.savedAt - a.savedAt).slice(0, MAX_CELLS);
  memory.clear();
  for (const entry of entries) memory.set(entry.cell, entry);
  const now = Date.now();
  for (const [cell, until] of failedUntil) if (until <= now) failedUntil.delete(cell);
  while (failedUntil.size > MAX_CELLS) {
    const first = failedUntil.keys().next();
    if (first.done) break;
    failedUntil.delete(first.value);
  }
  return entries;
}
function loadPersistentCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw || raw.length > 100000) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed.slice(0, MAX_CELLS)) {
      const entry = record(item);
      if (!entry || typeof entry.cell !== 'string' || !/^-?\d{1,3}\.\d{2},-?\d{1,3}\.\d{2}$/.test(entry.cell) || !finite(entry.savedAt, 0, Date.now())) continue;
      const [latitude, longitude] = entry.cell.split(',').map(Number);
      if (!validSkateCoordinate({ latitude, longitude })) continue;
      const weather = validateWeather(entry.weather);
      if (!weather) continue;
      const candidate = { cell: entry.cell, savedAt: entry.savedAt, weather };
      if (fresh(candidate) && (memory.get(candidate.cell)?.savedAt ?? -1) < candidate.savedAt) memory.set(candidate.cell, candidate);
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(trimMemory()));
  } catch { /* Weather storage is optional. */ }
}
function remember(entry: CachedWeather) {
  memory.set(entry.cell, entry);
  const entries = trimMemory();
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(entries)); } catch { /* Memory cache remains available. */ }
}

function parseForecast(value: unknown): SkateWeather | null {
  const data = record(value);
  const current = record(data?.current);
  const hourly = record(data?.hourly);
  if (!current || !hourly || !finite(current.time, 0, Date.now() / 1000 + 3600)) return null;
  const times = hourly.time;
  const rainfall = hourly.precipitation;
  if (!Array.isArray(times) || !Array.isArray(rainfall) || times.length !== rainfall.length || times.length > 48) return null;
  const completedHours = new Map<number, number>();
  for (let index = 0; index < times.length; index += 1) {
    const time: unknown = times[index];
    const rain: unknown = rainfall[index];
    if (finite(time, 0, current.time) && finite(rain, 0, 1000)) completedHours.set(time, rain);
  }
  const ordered = [...completedHours.entries()].sort((a, b) => b[0] - a[0]);
  const latest = ordered[0]?.[0];
  const sum = (hours: number): number | null => {
    if (latest === undefined || current.time as number - latest >= 3600) return null;
    let total = 0;
    for (let index = 0; index < hours; index += 1) {
      const amount = completedHours.get(latest - index * 3600);
      if (amount === undefined) return null;
      total += amount;
    }
    return total;
  };
  return validateWeather({ temperature: current.temperature_2m, windSpeed: current.wind_speed_10m,
    precipitation: current.precipitation, weatherCode: current.weather_code, recentRain: sum(3), dayRain: sum(24),
    humidity: current.relative_humidity_2m ?? null, dewPoint: current.dew_point_2m ?? null,
    solarRadiation: current.shortwave_radiation ?? null, validAt: current.time * 1000 });
}

export function concreteStatus(weather: SkateWeather | null, indoor?: boolean): ConcreteStatus {
  if (indoor === true) return 'protected';
  if (!weather) return 'unknown';
  // Conservative weather-based heuristics, not measurements of the skating surface.
  const freezingWeather = [48, 56, 57, 66, 67, 71, 73, 75, 77, 85, 86].includes(weather.weatherCode);
  if (weather.temperature <= 1 || freezingWeather) return 'ice';
  if (weather.precipitation > 0 || [51, 53, 55, 61, 63, 65, 80, 81, 82, 95, 96, 99].includes(weather.weatherCode)) return 'raining';
  if (weather.recentRain === null) return 'unknown';
  if (weather.recentRain > 0.5) return 'wet';
  if (weather.dayRain === null || weather.humidity === null || weather.dewPoint === null) return 'unknown';
  const dewSpread = weather.temperature - weather.dewPoint;
  if (weather.weatherCode === 45 || weather.humidity >= 90 || dewSpread <= 2) return 'damp';
  if (weather.dayRain > 0) {
    const dryingConditions = weather.temperature >= 8 && weather.humidity <= 75 && dewSpread >= 3 &&
      (weather.windSpeed >= 10 || (weather.solarRadiation !== null && weather.solarRadiation >= 120));
    return dryingConditions ? 'drying' : 'unknown';
  }
  return 'dry';
}

export function getCachedParkWeather(park: Skatepark, owner?: number | null): SkateWeather | null {
  if (!isWeatherEnabled(owner)) return null;
  const cell = publicParkCell(park);
  return cell ? getCachedCellWeather(cell) : null;
}

/** Cache lookup only. Never fetch or persist the current map center. */
export function shouldPrioritizeIndoor(latitude: number, longitude: number, owner?: number | null): boolean {
  if (!isWeatherEnabled(owner) || !validSkateCoordinate({ latitude, longitude })) return false;
  const cell = `${Number(latitude.toFixed(2)).toFixed(2)},${Number(longitude.toFixed(2)).toFixed(2)}`;
  const status = concreteStatus(getCachedCellWeather(cell));
  return status === 'raining' || status === 'wet' || status === 'ice' || status === 'damp';
}

function getCachedCellWeather(cell: string): SkateWeather | null {
  let entry = memory.get(cell);
  if (!entry || !fresh(entry)) {
    loadPersistentCache();
    entry = memory.get(cell);
  }
  return entry && fresh(entry) ? entry.weather : null;
}

/** Only call for the explicitly selected, verified public skatepark. */
export function getParkWeather(park: Skatepark, owner?: number | null): Promise<SkateWeather | null> {
  if (!isWeatherEnabled(owner)) return Promise.resolve(null);
  const cell = publicParkCell(park);
  if (!cell) return Promise.resolve(null);
  const cached = getCachedParkWeather(park, owner);
  if (cached) return Promise.resolve(cached);
  if (isNativePlatformRuntime() || getConnectivityHint() === 'offline') return Promise.resolve(null);
  const requestKey = `${owner}:${cell}`;
  const pending = inFlight.get(requestKey);
  if (pending) return pending;
  if (inFlight.size >= MAX_CELLS) return Promise.resolve(null);
  const now = Date.now();
  for (const [key, until] of failedUntil) if (until <= now) failedUntil.delete(key);
  if (now < rateLimitedUntil || now < (failedUntil.get(cell) ?? 0)) return Promise.resolve(null);
  const request = (async () => {
    const controller = new AbortController();
    const unsubscribe = subscribeWeatherPreference(() => {
      if (!isWeatherEnabled(owner)) controller.abort();
    });
    const timeout = window.setTimeout(() => controller.abort(), TIMEOUT);
    try {
      const [latitude, longitude] = cell.split(',');
      const query = new URLSearchParams({ latitude, longitude,
        current: 'temperature_2m,wind_speed_10m,precipitation,weather_code,relative_humidity_2m,dew_point_2m,shortwave_radiation', hourly: 'precipitation',
        past_hours: '25', forecast_hours: '3', timezone: 'GMT', timeformat: 'unixtime',
        temperature_unit: 'celsius', wind_speed_unit: 'kmh', precipitation_unit: 'mm' });
      const response = await fetch(`${ENDPOINT}?${query}`, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
      if (response.status === 429 || (response.status === 503 && response.headers.has('Retry-After'))) {
        rateLimitedUntil = Math.max(rateLimitedUntil, Date.now() + retryAfterDelay(response, TTL));
        return null;
      }
      if (!response.ok) throw new Error('Weather unavailable');
      const weather = parseForecast(await response.json());
      if (!weather) throw new Error('Invalid weather response');
      if (controller.signal.aborted || !isWeatherEnabled(owner)) return null;
      remember({ cell, savedAt: Date.now(), weather });
      return weather;
    } catch {
      if (controller.signal.aborted || !isWeatherEnabled(owner)) return null;
      failedUntil.set(cell, Date.now() + 60000);
      trimMemory();
      return null;
    } finally { window.clearTimeout(timeout); unsubscribe(); }
  })();
  inFlight.set(requestKey, request);
  void request.finally(() => inFlight.delete(requestKey));
  return request;
}
