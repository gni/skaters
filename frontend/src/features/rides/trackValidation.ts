import { haversineDistancePoints } from '@/shared/utils/distance';

export type TrackPoint = [number, number, number];

// Keep these limits aligned with backend/app/modules/rides/validation.py.
// Client-side filtering improves recording reliability; server validation
// remains authoritative.
export { MAX_TRACK_POINTS } from '@/shared/utils/rideLimits';

const MAX_SPEED_METERS_PER_SECOND = 55 / 3.6;
const GPS_NOISE_METERS = 25;
const SPEED_WINDOW_MS = 10_000;

function distance(first: TrackPoint, second: TrackPoint): number {
    return haversineDistancePoints(first[0], first[1], second[0], second[1]);
}

export function isPlausibleTrackPoint(
    path: readonly TrackPoint[],
    point: TrackPoint,
    recordedDistance: number,
    segmentDistance: number,
): boolean {
    if (path.length === 0) return true;

    const last = path[path.length - 1];
    const elapsed = point[2] - last[2];
    if (elapsed <= 0 || !Number.isFinite(segmentDistance)) return false;

    const segmentBudget = GPS_NOISE_METERS + MAX_SPEED_METERS_PER_SECOND * elapsed / 1000;
    if (segmentDistance > segmentBudget) return false;

    const first = path[0];
    const totalBudget = 2 * GPS_NOISE_METERS + MAX_SPEED_METERS_PER_SECOND * (point[2] - first[2]) / 1000;
    if (recordedDistance + segmentDistance > totalBudget) return false;

    if (elapsed <= SPEED_WINDOW_MS) {
        let anchorIndex = path.length - 1;
        let windowDistance = segmentDistance;

        while (anchorIndex > 0 && point[2] - path[anchorIndex - 1][2] <= SPEED_WINDOW_MS) {
            windowDistance += distance(path[anchorIndex - 1], path[anchorIndex]);
            anchorIndex -= 1;
        }

        const windowElapsed = point[2] - path[anchorIndex][2];
        const windowBudget = 2 * GPS_NOISE_METERS + MAX_SPEED_METERS_PER_SECOND * windowElapsed / 1000;
        if (windowDistance > windowBudget) return false;
    }

    return true;
}
