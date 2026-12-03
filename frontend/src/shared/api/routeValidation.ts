import type { components } from './generated';

export type ValidatedRoute = components['schemas']['ParkRoute'];

// Keep aligned with backend/app/integrations/routing.py.
const MAX_ROUTE_POINTS = 20_000;

/** Validate routing responses before passing coordinates to the map renderer. */
export function validateRoute(value: unknown): ValidatedRoute {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Invalid route response');
    }
    const source = value as Record<string, unknown>;
    const { distance_m, duration_s, path } = source;
    if (typeof distance_m !== 'number' || !Number.isFinite(distance_m) || distance_m < 0 ||
        typeof duration_s !== 'number' || !Number.isFinite(duration_s) || duration_s < 0 ||
        !Array.isArray(path) || path.length < 2 || path.length > MAX_ROUTE_POINTS) {
        throw new Error('Invalid route response');
    }
    const coordinates: [number, number][] = path.map(point => {
        if (!Array.isArray(point) || point.length !== 2) throw new Error('Invalid route point');
        const [latitude, longitude] = point;
        if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
            typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
            throw new Error('Invalid route point');
        }
        return [latitude, longitude];
    });
    return { distance_m, duration_s, path: coordinates };
}
