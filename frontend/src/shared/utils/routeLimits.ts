import { haversineDistancePoints } from './distance';

// Keep aligned with backend/app/integrations/routing.py.
export const MAX_ROUTE_RADIUS_METERS = 50_000;

export function isWithinRouteRadius(origin: readonly [number, number], destination: readonly [number, number]): boolean {
  return haversineDistancePoints(origin[0], origin[1], destination[0], destination[1]) <= MAX_ROUTE_RADIUS_METERS;
}
