/** Recording limits aligned with the authoritative backend ride validation. */
export const MAX_TRACK_POINTS = 5_000;

/** Recorder sample filtering, distinct from backend upload timestamp tolerance. */
export const GPS_SAMPLE_MAX_AGE_MS = 15_000;
export const GPS_MAX_ACCURACY_METERS = 50;

/** Maximum Unix millisecond timestamp supported by backend datetime values. */
export const MAX_RIDE_TIMESTAMP_MS = 253402300799999;

/** Maximum permitted divergence between wall and monotonic recording clocks. */
export const RECORDING_CLOCK_DRIFT_MS = 15_000;
