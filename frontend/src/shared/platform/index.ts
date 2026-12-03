import type {
  ApiTransport, ForegroundLocation, NativePlatformRuntime,
  PlatformCapabilities, PlatformLocks, PlatformLifecycle, PlatformMapServices, NativeRecordingCapability,
} from './contracts';
import type { OfflineMapBridge } from './native/offlineMapBridge';
import { parseClientVersion } from './clientVersion';
import type { LocationSocketTransport } from './locationSocket';
import { browserLocationSocket } from './browser/locationSocket';
import { browserLocks } from './browser/locks';
import { keepRecordingScreenAwake } from './browser/wakeLock';
import { browserLifecycle } from './browser/lifecycle';
import { browserLocation } from './browser/location';
import { browserApiRequest } from './browser/network';
import { browserMapServices } from './browser/maps';
import { getConnectivityHint, subscribeToConnectivity } from './connectivity';
import { publishBrowserAuthTransition, subscribeBrowserAuthTransitions, type AuthTransition } from './browser/authSync';

export type {
  ApiTransport, ForegroundLocation, NativePlatformRuntime,
  PlatformCapabilities, PlatformKind, PlatformLocks, PlatformLifecycle,
  PlatformMapServices, GeocoderOperation,
} from './contracts';

export { isWideLayout, subscribeToWideLayout } from './browser/viewport';
export { getConnectivityHint, subscribeToConnectivity, useConnectivityHint } from './connectivity';
export type { ConnectivityHint } from './connectivity';

let nativeRuntime: Readonly<NativePlatformRuntime> | undefined;
let runtimeUsed = false;

/** Install once, before mounting React or starting application requests. */
export function installNativePlatformRuntime(runtime: NativePlatformRuntime): void {
  if (nativeRuntime || runtimeUsed) {
    throw new Error('Platform runtime has already been initialized');
  }
  if (!['android', 'ios', 'windows', 'macos', 'linux'].includes(runtime.platform)) {
    throw new Error('Unsupported native platform');
  }
  if (typeof runtime.apiRequest !== 'function' ||
      typeof runtime.location?.isAvailable !== 'function' ||
      typeof runtime.location?.getCurrentPosition !== 'function' ||
      typeof runtime.location?.watchPosition !== 'function' ||
      typeof runtime.mapServices?.getTileUrl !== 'function' ||
      typeof runtime.mapServices?.loadTile !== 'function' ||
      typeof runtime.mapServices?.geocoderRequest !== 'function' ||
      typeof runtime.locks?.isAvailable !== 'function' ||
      typeof runtime.locks?.requestExclusive !== 'function' ||
      typeof runtime.lifecycle?.isHidden !== 'function' ||
      typeof runtime.lifecycle?.onVisibilityChange !== 'function' ||
      typeof runtime.lifecycle?.onPageHide !== 'function') {
    throw new Error('Native platform runtime is incomplete');
  }
  if (runtime.backgroundRideRecording === true) {
    const recording = runtime.recording;
    if (!['android', 'ios'].includes(runtime.platform) ||
        typeof recording?.requestPermissions !== 'function' ||
        typeof recording.bridge?.isRecording !== 'function' ||
        typeof recording.bridge?.inventory !== 'function' ||
        typeof recording.bridge?.detail !== 'function' ||
        typeof recording.bridge?.status !== 'function' ||
        typeof recording.bridge?.start !== 'function' ||
        typeof recording.bridge?.stop !== 'function' ||
        typeof recording.bridge?.stopActive !== 'function' ||
        typeof recording.bridge?.upload !== 'function' ||
        typeof recording.bridge?.discard !== 'function') {
      throw new Error('Native recording runtime is incomplete');
    }
  } else if (runtime.backgroundRideRecording !== false || runtime.recording !== undefined) {
    throw new Error('Invalid native recording capability');
  }
  if (runtime.offlineMaps !== undefined) {
    const maps = runtime.offlineMaps;
    if (typeof maps?.catalog !== 'function' || typeof maps?.installed !== 'function' ||
        typeof maps?.install !== 'function' || typeof maps?.progress !== 'function' ||
        typeof maps?.cancel !== 'function' || typeof maps?.remove !== 'function' ||
        typeof maps?.tile !== 'function' || typeof maps?.parks !== 'function') {
      throw new Error('Native offline map runtime is incomplete');
    }
  }
  if (runtime.locationSocket !== undefined && typeof runtime.locationSocket?.open !== 'function') {
    throw new Error('Native location socket runtime is incomplete');
  }
  nativeRuntime = Object.freeze({ ...runtime });
}

function currentRuntime(): Readonly<NativePlatformRuntime> | undefined {
  runtimeUsed = true;
  return nativeRuntime;
}

export function getInstalledClientVersion(): string | null {
  const version = currentRuntime()?.installedVersion;
  return typeof version === 'string' && parseClientVersion(version) !== null ? version : null;
}

type AdapterKey = 'location' | 'apiRequest' | 'mapServices' | 'locks' | 'lifecycle';

function selectAdapter<K extends AdapterKey>(key: K, browser: NativePlatformRuntime[K]): NativePlatformRuntime[K] {
  const runtime = currentRuntime();
  return runtime === undefined ? browser : runtime[key];
}

export const foregroundLocation: ForegroundLocation = {
  isAvailable() {
    return selectAdapter('location', browserLocation).isAvailable();
  },
  getCurrentPosition(onPosition, onError, options) {
    return selectAdapter('location', browserLocation).getCurrentPosition(onPosition, onError, options);
  },
  watchPosition(onPosition, onError, options) {
    return selectAdapter('location', browserLocation).watchPosition(onPosition, onError, options);
  },
};

export const platformApiRequest: ApiTransport = (path, options) => {
  return selectAdapter('apiRequest', browserApiRequest)(path, options);
};

export const platformMapServices: PlatformMapServices = {
  getTileUrl() {
    return currentRuntime() === undefined ? browserMapServices.getTileUrl() : null;
  },
  loadTile(z, x, y, signal) {
    const services = currentRuntime()?.mapServices;
    if (!services?.loadTile) return Promise.reject(new Error('Native tile service unavailable'));
    return services.loadTile(z, x, y, signal);
  },
  geocoderRequest(operation, params, signal) {
    return selectAdapter('mapServices', browserMapServices).geocoderRequest(operation, params, signal);
  },
};

/** Optional browser enhancement; never invoke a WebView wake lock for native clients. */
export function holdBrowserRecordingWakeLock(): () => void {
  if (currentRuntime() !== undefined) return () => undefined;
  try { return keepRecordingScreenAwake(); }
  catch { return () => undefined; }
}

export const platformLocks: PlatformLocks = {
  isAvailable() {
    return selectAdapter('locks', browserLocks).isAvailable();
  },
  requestExclusive(name, operation, signal) {
    return selectAdapter('locks', browserLocks).requestExclusive(name, operation, signal);
  },
};

export const platformLifecycle: PlatformLifecycle = {
  isHidden() {
    return selectAdapter('lifecycle', browserLifecycle).isHidden();
  },
  onVisibilityChange(listener) {
    return selectAdapter('lifecycle', browserLifecycle).onVisibilityChange(listener);
  },
  onPageHide(listener) {
    return selectAdapter('lifecycle', browserLifecycle).onPageHide(listener);
  },
};

export type ForegroundRecoveryReason = 'foreground' | 'reconnect' | 'wake';

/** Recover visible workspaces after backgrounding, connectivity changes or suspended timers. */
export function subscribeToForegroundRecovery(listener: (reason: ForegroundRecoveryReason) => void, minimumHiddenMs = 0): () => void {
  let hidden = platformLifecycle.isHidden();
  let hiddenSince = hidden ? Date.now() : null;
  let connectivity = getConnectivityHint();
  let reconnectPending = false;
  let lastTick = Date.now();
  let lastRecovery = -Infinity;
  const recover = (reason: ForegroundRecoveryReason) => {
    if (platformLifecycle.isHidden()) return;
    const now = performance.now();
    if (now - lastRecovery < 500) return;
    lastRecovery = now;
    listener(reason);
  };
  const releaseVisibility = platformLifecycle.onVisibilityChange(() => {
    const wasHidden = hidden;
    hidden = platformLifecycle.isHidden();
    lastTick = Date.now();
    if (!wasHidden && hidden) hiddenSince = lastTick;
    if (wasHidden && !hidden) {
      const elapsed = hiddenSince === null ? 0 : lastTick - hiddenSince;
      hiddenSince = null;
      if (reconnectPending) {
        reconnectPending = false;
        recover('reconnect');
      } else if (elapsed >= minimumHiddenMs || elapsed < 0) recover('foreground');
    }
  });
  const releaseConnectivity = subscribeToConnectivity(() => {
    const previous = connectivity;
    connectivity = getConnectivityHint();
    if (connectivity === 'offline') reconnectPending = false;
    if (previous === 'offline' && connectivity === 'possibly-online') {
      if (platformLifecycle.isHidden()) reconnectPending = true;
      else recover('reconnect');
    }
  });
  const timer = window.setInterval(() => {
    const now = Date.now();
    const elapsed = now - lastTick;
    lastTick = now;
    if (elapsed >= 60_000 || elapsed < 0) recover('wake');
  }, 15_000);
  return () => {
    releaseVisibility();
    releaseConnectivity();
    window.clearInterval(timer);
  };
}

export function isBrowserLiveLocationAvailable(): boolean {
  return currentRuntime() === undefined && window.location.protocol === 'https:';
}

export function isLocationContextTrusted(): boolean {
  return currentRuntime() !== undefined || window.isSecureContext;
}

export function isNativePlatformRuntime(): boolean {
  return currentRuntime() !== undefined;
}

export type { AuthTransition } from './browser/authSync';

export function publishAuthTransition(type: AuthTransition, deletedAccountId?: number): void {
  if (!isNativePlatformRuntime()) publishBrowserAuthTransition(type, deletedAccountId);
}

export function subscribeAuthTransitions(listener: (type: AuthTransition, deletedAccountId?: number) => void): () => void {
  if (isNativePlatformRuntime()) return () => undefined;
  return subscribeBrowserAuthTransitions(listener);
}

export function getNativeRecordingCapability(): NativeRecordingCapability | undefined {
  return currentRuntime()?.recording;
}

export function getLocationSocketTransport(): LocationSocketTransport | undefined {
  const runtime = currentRuntime();
  if (runtime !== undefined) return runtime.locationSocket;
  return window.location.protocol === 'https:' && typeof WebSocket !== 'undefined' ? browserLocationSocket : undefined;
}

export function getNativeOfflineMaps(): OfflineMapBridge | undefined {
  return currentRuntime()?.offlineMaps;
}

export function getPlatformCapabilities(): PlatformCapabilities {
  const runtime = currentRuntime();
  return {
    platform: runtime?.platform ?? 'browser',
    foregroundLocation: foregroundLocation.isAvailable(),
    backgroundRideRecording: runtime?.backgroundRideRecording ?? false,
  };
}
