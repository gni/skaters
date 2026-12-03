import { Capacitor } from '@capacitor/core';
import { Geolocation, type Position, type PositionOptions as CapacitorPositionOptions } from '@capacitor/geolocation';
import type { NativeLocationBridge, NativeLocationFix } from '../../../frontend/src/shared/platform/native/location';
import { getMobilePlatform } from './app-events';

function isAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Geolocation');
}

function requireAvailable(): void {
  getMobilePlatform();
  if (!isAvailable()) throw { code: 2 };
}

function normalizeError(error: unknown): { code: number } {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === 1 || code === 'OS-PLUG-GLOC-0003' || code === 'OS-PLUG-GLOC-0008') return { code: 1 };
  if (code === 3 || code === 'OS-PLUG-GLOC-0010') return { code: 3 };
  return { code: 2 };
}

let permissionQueue: Promise<void> = Promise.resolve();

function ensurePermission(highAccuracy: boolean): Promise<boolean> {
  const operation = permissionQueue.then(async () => {
    const platform = getMobilePlatform();
    let permission = await Geolocation.checkPermissions();
    if (permission.location === 'granted') return highAccuracy;
    if (permission.coarseLocation === 'granted') return false;

    const key = platform === 'android' && !highAccuracy ? 'coarseLocation' : 'location';
    if (permission[key] === 'prompt' || permission[key] === 'prompt-with-rationale') {
      permission = await Geolocation.requestPermissions({ permissions: [key] });
    }
    if (permission.location === 'granted') return highAccuracy;
    if (permission.coarseLocation === 'granted') return false;
    throw { code: 1 };
  });
  permissionQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

/** Explicit recording action only. Never starts a location watch. */
export function requestPreciseRidePermission(): Promise<void> {
  const operation = permissionQueue.then(async () => {
    requireAvailable();
    let permission = await Geolocation.checkPermissions();
    if (permission.location === 'prompt' || permission.location === 'prompt-with-rationale') {
      permission = await Geolocation.requestPermissions({ permissions: ['location'] });
    }
    if (permission.location !== 'granted') throw new Error('Precise location permission required');
    // Native recording independently checks full accuracy on iOS and fine permission on Android.
  });
  permissionQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

function bounded(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined || Number.isNaN(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, value));
}

async function nativeOptions(options?: PositionOptions): Promise<CapacitorPositionOptions> {
  requireAvailable();
  const enableHighAccuracy = await ensurePermission(options?.enableHighAccuracy === true);
  return {
    enableHighAccuracy,
    timeout: bounded(options?.timeout, 15000, 1, 60000),
    maximumAge: bounded(options?.maximumAge, 0, 0, 300000),
    enableLocationFallback: true,
  };
}

function optionalMeasurement(value: number | null | undefined, minimum = -Infinity, maximum = Infinity): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum ? value : null;
}

function toFix(position: Position): NativeLocationFix {
  const { coords, timestamp } = position;
  const heading = optionalMeasurement(coords.heading, 0, 360);
  return {
    latitude: coords.latitude,
    longitude: coords.longitude,
    accuracy: coords.accuracy,
    altitude: optionalMeasurement(coords.altitude),
    altitudeAccuracy: optionalMeasurement(coords.altitudeAccuracy, 0),
    speed: optionalMeasurement(coords.speed, 0),
    heading: heading === 360 ? 0 : heading,
    timestamp,
  };
}

export const mobileLocationBridge: NativeLocationBridge = {
  isAvailable,
  async getCurrentPosition(options) {
    try {
      return toFix(await Geolocation.getCurrentPosition(await nativeOptions(options)));
    } catch (error) {
      throw normalizeError(error);
    }
  },
  async watchPosition(onPosition, onError, options) {
    try {
      const config = await nativeOptions(options);
      let active = true;
      const id = await Geolocation.watchPosition({ ...config, interval: 2000, minimumUpdateInterval: 1000 }, (position, error) => {
        if (!active) return;
        if (error || !position) {
          onError(normalizeError(error));
          return;
        }
        onPosition(toFix(position));
      });
      let cleanup: Promise<void> | undefined;
      return () => {
        active = false;
        if (!cleanup) {
          cleanup = Geolocation.clearWatch({ id }).catch(error => {
            cleanup = undefined;
            throw normalizeError(error);
          });
        }
        return cleanup;
      };
    } catch (error) {
      throw normalizeError(error);
    }
  },
};
