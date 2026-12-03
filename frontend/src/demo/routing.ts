import { validateRoute } from '@/shared/api/routeValidation';

type Destination = { latitude: number; longitude: number };
const DEFAULT_ROUTE_URL = 'https://valhalla1.openstreetmap.de/route';
let nextRequestAt = 0;
let requesting = false;

function error(detail: string, status: number): Response {
  return Response.json({ detail }, { status });
}

function routingEndpoint(): string {
  const url = new URL(import.meta.env.VITE_DEMO_ROUTING_URL || DEFAULT_ROUTE_URL);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid public routing endpoint');
  }
  return url.href;
}

export async function demoRoute(origin: Record<string, unknown>, destination: Destination, signal?: AbortSignal | null): Promise<Response> {
  signal?.throwIfAborted();
  const { latitude, longitude, mode } = origin;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
      (mode !== 'walking' && mode !== 'cycling')) {
    return error('Invalid departure coordinates or travel mode.', 422);
  }
  const radians = (value: number) => value * Math.PI / 180;
  const a = Math.sin(radians(destination.latitude - latitude) / 2) ** 2 +
    Math.cos(radians(latitude)) * Math.cos(radians(destination.latitude)) * Math.sin(radians(destination.longitude - longitude) / 2) ** 2;
  if (2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a)))) > 50000) {
    return error('In-app directions are limited to a 50 km radius from your departure point. Choose a closer departure point.', 422);
  }
  if (requesting || Date.now() < nextRequestAt) return error('Please wait a moment before trying another route.', 429);
  requesting = true;
  nextRequestAt = Date.now() + 1100;
  try {
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
    const response = await fetch(routingEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Client-Id': 'gni.github.io/skaters' },
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'strict-origin', redirect: 'error', signal: requestSignal,
      body: JSON.stringify({
        locations: [{ lat: latitude, lon: longitude }, { lat: destination.latitude, lon: destination.longitude }],
        costing: mode === 'walking' ? 'pedestrian' : 'bicycle',
        format: 'osrm', shape_format: 'geojson', units: 'kilometers',
        ...(mode === 'walking' ? { costing_options: { pedestrian: { walking_speed: 6.5 } } } : {}),
      }),
    });
    if (response.status === 429) {
      nextRequestAt = Date.now() + 60000;
      return error('The public routing service is busy. Please try again later.', 429);
    }
    if (response.status === 400) return error('No route found for this travel mode.', 422);
    if (!response.ok) throw new Error('Routing unavailable');
    const text = await response.text();
    if (text.length > 2000000) throw new Error('Route response too large');
    const result = JSON.parse(text);
    const route = result.routes?.[0];
    const geometry = route?.geometry;
    if (geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates) || geometry.coordinates.length < 2 || geometry.coordinates.length > 20000) throw new Error('Invalid route geometry');
    const validated = validateRoute({
      distance_m: route.distance,
      duration_s: route.duration,
      path: geometry.coordinates.map((point: unknown) => Array.isArray(point) && point.length === 2 ? [point[1], point[0]] : null),
    });
    requestSignal.throwIfAborted();
    return Response.json(validated, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    signal?.throwIfAborted();
    return error('Public routing is temporarily unavailable.', 503);
  } finally {
    requesting = false;
  }
}
