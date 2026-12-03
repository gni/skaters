export type SkateCoordinate = Readonly<{ latitude: number; longitude: number }>;

const EARTH_RADIUS_KM = 6371;
const PUSH_SPEED_KMH = 12;
const URBAN_PATH_FACTOR = 1.25;
const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const J1970 = 2440588;
const J2000 = 2451545;
const J0 = 0.0009;

export function validSkateCoordinate(point: SkateCoordinate): boolean {
  return Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180;
}

export function directDistanceKm(from: SkateCoordinate, to: SkateCoordinate): number {
  const latitude = (to.latitude - from.latitude) * RAD;
  const longitude = (to.longitude - from.longitude) * RAD;
  const a = Math.sin(latitude / 2) ** 2 + Math.cos(from.latitude * RAD) *
    Math.cos(to.latitude * RAD) * Math.sin(longitude / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.max(0, Math.min(1, a))));
}

export type PushEstimate = Readonly<{
  directKm: number;
  distanceKm: number;
  minutes: number;
}>;

function estimateDistance(directKm: number): PushEstimate {
  const distanceKm = directKm * URBAN_PATH_FACTOR;
  return { directKm, distanceKm, minutes: Math.ceil(distanceKm / PUSH_SPEED_KMH * 60) };
}

export function estimatePush(from: SkateCoordinate, to: SkateCoordinate): PushEstimate | null {
  if (!validSkateCoordinate(from) || !validSkateCoordinate(to)) return null;
  return estimateDistance(directDistanceKm(from, to));
}

export function estimateSessionPush(stops: readonly SkateCoordinate[]): PushEstimate | null {
  if (!stops.every(validSkateCoordinate)) return null;
  let directKm = 0;
  for (let index = 1; index < stops.length; index += 1) {
    directKm += directDistanceKm(stops[index - 1], stops[index]);
  }
  return estimateDistance(directKm);
}

export type SolarDay = Readonly<{
  state: 'day' | 'night' | 'polar-day' | 'polar-night';
  sunrise: number | null;
  sunset: number | null;
  minutesUntilSunset: number | null;
}>;

function fromJulian(julian: number): number {
  return (julian + 0.5 - J1970) * DAY_MS;
}

/** Approximate solar events as UTC epoch milliseconds, independent of the device timezone. */
export function calculateSolarDay(point: SkateCoordinate, now: number): SolarDay | null {
  if (!validSkateCoordinate(point) || !Number.isFinite(now)) return null;
  const westLongitude = -point.longitude * RAD;
  const latitude = point.latitude * RAD;
  const days = now / DAY_MS - 0.5 + J1970 - J2000;
  const cycle = Math.round(days - J0 - westLongitude / (2 * Math.PI));
  const approximateTransit = J0 + westLongitude / (2 * Math.PI) + cycle;
  const anomaly = RAD * (357.5291 + 0.98560028 * approximateTransit);
  const equationOfCenter = RAD * (1.9148 * Math.sin(anomaly) +
    0.02 * Math.sin(2 * anomaly) + 0.0003 * Math.sin(3 * anomaly));
  const solarLongitude = anomaly + equationOfCenter + 102.9372 * RAD + Math.PI;
  const declination = Math.asin(Math.sin(solarLongitude) * Math.sin(23.4397 * RAD));
  const transit = J2000 + approximateTransit + 0.0053 * Math.sin(anomaly) - 0.0069 * Math.sin(2 * solarLongitude);
  const altitude = -0.833 * RAD;
  const numerator = Math.sin(altitude) - Math.sin(latitude) * Math.sin(declination);
  const denominator = Math.cos(latitude) * Math.cos(declination);
  if (Math.abs(denominator) < 1e-12 || numerator < -denominator || numerator > denominator) {
    const polarDay = numerator < 0;
    return { state: polarDay ? 'polar-day' : 'polar-night', sunrise: null, sunset: null, minutesUntilSunset: null };
  }
  const hourAngle = Math.acos(Math.max(-1, Math.min(1, numerator / denominator)));
  const sunrise = fromJulian(transit - hourAngle / (2 * Math.PI));
  const sunset = fromJulian(transit + hourAngle / (2 * Math.PI));
  const daylight = now >= sunrise && now < sunset;
  return { state: daylight ? 'day' : 'night', sunrise, sunset,
    minutesUntilSunset: daylight ? Math.ceil((sunset - now) / 60000) : null };
}
