export type NativeRideStopReason =
  | 'user'
  | 'point_limit'
  | 'duration_limit'
  | 'permission_lost'
  | 'location_unavailable'
  | 'storage_failure'
  | 'process_interrupted'
  | 'session_changed'
  | 'clock_changed';

export type NativeRidePoint = readonly [latitude: number, longitude: number, timestamp: number];

export interface NativeRideDraft {
  readonly clientRideId: string;
  readonly startedAt: number;
  readonly stoppedAt: number | null;
  readonly stopReason: NativeRideStopReason | null;
  readonly updatedAt: number;
  readonly revision: number;
  readonly title: string;
  readonly path: readonly NativeRidePoint[];
  readonly isRecording: boolean;
  readonly canUpload: boolean;
  readonly uploadFrozen: boolean;
}

export const MAX_NATIVE_RIDE_DRAFTS = 10;

export interface NativeRideSummary {
  readonly clientRideId: string;
  readonly startedAt: number;
  readonly stoppedAt: number | null;
  readonly revision: number;
  readonly title: string;
  readonly uploadFrozen: boolean;
  readonly pointCount: number;
}

export interface NativeRideInventory {
  readonly drafts: readonly NativeRideSummary[];
  readonly canStart: boolean;
  readonly canStartLocal: boolean;
}

export interface NativeRideRevision {
  readonly clientRideId: string;
  readonly revision: number;
}

export interface NativeRideSnapshot {
  readonly draft: NativeRideDraft | null;
}

export interface NativeRideStartResult {
  readonly clientRideId: string;
  readonly startedAt: number;
  readonly ready: true;
}

export interface NativeRideUploadResult {
  readonly status: number;
  readonly savedRideId: number | null;
}

/** Internal native bridge. Account identity is resolved exclusively by native code. */
export interface NativeRecordingBridge {
  isRecording(binding: string): Promise<boolean>;
  inventory(binding: string): Promise<NativeRideInventory>;
  detail(binding: string, clientRideId: string): Promise<NativeRideSnapshot>;
  status(binding: string, previous?: NativeRideDraft): Promise<NativeRideSnapshot>;
  start(binding: string, localOnly: boolean): Promise<NativeRideStartResult>;
  stop(binding: string, clientRideId: string): Promise<void>;
  stopActive(binding: string): Promise<void>;
  upload(binding: string, clientRideId: string, revision: number, title: string): Promise<NativeRideUploadResult>;
  discard(binding: string, clientRideId: string, revision: number): Promise<void>;
}
