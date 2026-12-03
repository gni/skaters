import type { ForegroundLocation } from '../contracts';

export interface NativeLocationFix {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracy: number;
  readonly altitude: number | null;
  readonly altitudeAccuracy: number | null;
  readonly heading: number | null;
  readonly speed: number | null;
  readonly timestamp: number;
}

export interface NativeLocationBridge {
  isAvailable(): boolean;
  getCurrentPosition(options?: PositionOptions): Promise<NativeLocationFix>;
  watchPosition(
    onPosition: (position: NativeLocationFix) => void,
    onError: (error: unknown) => void,
    options?: PositionOptions,
  ): Promise<() => Promise<void>>;
}

function optionalNumber(value: number | null, minimum = -Infinity): boolean {
  return value === null || (Number.isFinite(value) && value >= minimum);
}

function toPosition(fix: NativeLocationFix): GeolocationPosition {
  if (!Number.isFinite(fix.latitude) || Math.abs(fix.latitude) > 90 ||
      !Number.isFinite(fix.longitude) || Math.abs(fix.longitude) > 180 ||
      !Number.isFinite(fix.accuracy) || fix.accuracy < 0 ||
      !Number.isFinite(fix.timestamp) || fix.timestamp <= 0 ||
      !optionalNumber(fix.altitude) || !optionalNumber(fix.altitudeAccuracy, 0) ||
      !optionalNumber(fix.speed, 0) || !optionalNumber(fix.heading, 0) ||
      (fix.heading !== null && fix.heading >= 360)) {
    throw new Error('Invalid native location fix');
  }
  const values = {
    latitude: fix.latitude, longitude: fix.longitude, accuracy: fix.accuracy,
    altitude: fix.altitude, altitudeAccuracy: fix.altitudeAccuracy,
    heading: fix.heading, speed: fix.speed,
  };
  const coords = { ...values, toJSON: () => ({ ...values }) };
  const timestamp = fix.timestamp;
  const position = { coords, timestamp, toJSON: () => ({ coords: { ...values }, timestamp }) };
  return position;
}

function toError(error: unknown): GeolocationPositionError {
  const nativeCode = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  const code = nativeCode === 1 || nativeCode === 3 ? nativeCode : 2;
  const message = code === 1 ? 'Location permission denied' : code === 3 ? 'Location request timed out' : 'Location unavailable';
  return { code, message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
}

function deliver(fix: NativeLocationFix, onPosition: PositionCallback, onError: PositionErrorCallback): void {
  let position: GeolocationPosition;
  try {
    position = toPosition(fix);
  } catch (error) {
    onError(toError(error));
    return;
  }
  onPosition(position);
}

async function releaseWatch(stop: () => Promise<void>): Promise<void> {
  try {
    await stop();
  } catch {
    await stop();
  }
}

export function createNativeForegroundLocation(bridge: NativeLocationBridge): ForegroundLocation {
  return {
    isAvailable: () => bridge.isAvailable(),
    getCurrentPosition(onPosition, onError, options) {
      void Promise.resolve().then(() => bridge.getCurrentPosition(options)).then(
        fix => queueMicrotask(() => deliver(fix, onPosition, onError)),
        error => queueMicrotask(() => onError(toError(error))),
      );
    },
    watchPosition(onPosition, onError, options) {
      let active = true;
      let release: (() => Promise<void>) | undefined;
      const reportError = (error: unknown) => queueMicrotask(() => {
        if (active) onError(toError(error));
      });
      void Promise.resolve().then(async () => {
        if (!active) return;
        const stop = await bridge.watchPosition(
          fix => queueMicrotask(() => {
            if (active) deliver(fix, onPosition, onError);
          }),
          reportError,
          options,
        );
        if (!active) await releaseWatch(stop);
        else release = stop;
      }).catch(reportError);
      return () => {
        if (!active) return;
        active = false;
        const stop = release;
        release = undefined;
        if (stop) void releaseWatch(stop).catch(() => undefined);
      };
    },
  };
}
