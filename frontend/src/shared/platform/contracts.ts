import type { NativeRecordingBridge } from './native/recording';
import type { OfflineMapBridge } from './native/offlineMapBridge';
import type { LocationSocketTransport } from './locationSocket';

export interface NativeRecordingCapability {
  readonly bridge: NativeRecordingBridge;
  requestPermissions(): Promise<void>;
  openBatterySettings?(): Promise<boolean>;
}

export type PlatformKind = 'browser' | 'android' | 'ios' | 'windows' | 'macos' | 'linux';

export interface PlatformCapabilities {
  readonly platform: PlatformKind;
  readonly foregroundLocation: boolean;
  readonly backgroundRideRecording: boolean;
}

export type GeocoderOperation = 'search' | 'reverse';

export interface PlatformMapServices {
  getTileUrl(): string | null;
  loadTile?(z: number, x: number, y: number, signal?: AbortSignal): Promise<string>;
  geocoderRequest(operation: GeocoderOperation, params: URLSearchParams, signal?: AbortSignal): Promise<Response>;
}

export interface NativePlatformRuntime {
  readonly platform: Exclude<PlatformKind, 'browser'>;
  readonly installedVersion?: string | null;
  readonly location: ForegroundLocation;
  readonly apiRequest: ApiTransport;
  readonly mapServices: PlatformMapServices;
  readonly locks: PlatformLocks;
  readonly lifecycle: PlatformLifecycle;
  readonly backgroundRideRecording: boolean;
  readonly recording?: NativeRecordingCapability;
  readonly offlineMaps?: OfflineMapBridge;
  readonly locationSocket?: LocationSocketTransport;
}

export interface PlatformLocks {
  isAvailable(): boolean;
  requestExclusive<T>(name: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

export interface PlatformLifecycle {
  isHidden(): boolean;
  onVisibilityChange(listener: () => void): () => void;
  onPageHide(listener: () => void): () => void;
}

export type ApiTransport = (path: string, options?: RequestInit) => Promise<Response>;

export interface ForegroundLocation {
  isAvailable(): boolean;
  getCurrentPosition(
    onPosition: PositionCallback,
    onError: PositionErrorCallback,
    options?: PositionOptions,
  ): void;
  watchPosition(
    onPosition: PositionCallback,
    onError: PositionErrorCallback,
    options?: PositionOptions,
  ): () => void;
}
