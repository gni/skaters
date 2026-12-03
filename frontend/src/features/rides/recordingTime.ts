import { MAX_RIDE_TIMESTAMP_MS, RECORDING_CLOCK_DRIFT_MS } from '../../shared/utils/rideLimits.ts';
import type { TrackPoint } from './trackValidation.ts';

export type RecordingClock = {
    wallAnchor: number;
    monotonicAnchor: number;
    lastValidWall: number;
};

export function readRecordingTime(
    clock: RecordingClock,
    now = Date.now(),
    monotonicNow = performance.now(),
): number | null {
    const wallElapsed = now - clock.wallAnchor;
    const monotonicElapsed = monotonicNow - clock.monotonicAnchor;
    if (!Number.isSafeInteger(now) || now <= 0 || now > MAX_RIDE_TIMESTAMP_MS ||
        !Number.isFinite(monotonicElapsed) || monotonicElapsed < 0 ||
        now < clock.lastValidWall ||
        Math.abs(wallElapsed - monotonicElapsed) > RECORDING_CLOCK_DRIFT_MS) {
        return null;
    }
    clock.lastValidWall = now;
    return now;
}

export function normalizeRideTimestamp(timestamp: number): number | null {
    const normalized = Math.floor(timestamp);
    return Number.isSafeInteger(normalized) && normalized > 0 && normalized <= MAX_RIDE_TIMESTAMP_MS
        ? normalized
        : null;
}

/** Normalize legacy timestamps without modifying the original recorded track. */
export function normalizeRideTrackTimestamps(path: readonly TrackPoint[]): TrackPoint[] | null {
    const normalized: TrackPoint[] = [];
    let previous = 0;
    for (const [latitude, longitude, timestamp] of path) {
        const recordedAt = normalizeRideTimestamp(timestamp);
        if (recordedAt === null || recordedAt <= previous) return null;
        normalized.push([latitude, longitude, recordedAt]);
        previous = recordedAt;
    }
    return normalized;
}
