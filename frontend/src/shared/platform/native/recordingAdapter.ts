import type {
  NativeRecordingBridge,
  NativeRideDraft,
  NativeRidePoint,
  NativeRideSnapshot,
  NativeRideRevision,
  NativeRideInventory,
  NativeRideSummary,
  NativeRideStopReason,
} from './recording';
import { MAX_NATIVE_RIDE_DRAFTS } from './recording';
import { MAX_TRACK_POINTS as MAX_POINTS, MAX_RIDE_TIMESTAMP_MS as MAX_TIMESTAMP } from '@/shared/utils/rideLimits';

/** Untrusted response boundary for the platform plugin. */
export interface NativeRecordingTransport {
  state(binding: string): Promise<unknown>;
  inventory(binding: string): Promise<unknown>;
  detail(binding: string, clientRideId: string): Promise<unknown>;
  status(binding: string, known?: NativeRideRevision): Promise<unknown>;
  start(binding: string, localOnly: boolean): Promise<unknown>;
  stop(binding: string, clientRideId: string): Promise<unknown>;
  stopActive(binding: string): Promise<unknown>;
  upload(binding: string, clientRideId: string, revision: number, title: string): Promise<unknown>;
  discard(binding: string, clientRideId: string, revision: number): Promise<unknown>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STOP_REASONS: readonly NativeRideStopReason[] = [
  'user', 'point_limit', 'duration_limit', 'permission_lost', 'location_unavailable',
  'storage_failure', 'process_interrupted', 'session_changed', 'clock_changed',
];

function invalid(): never {
  throw new Error('Invalid native recording data');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 36 || !UUID_PATTERN.test(value)) return invalid();
  return value;
}

function binding(value: string): string {
  if (typeof value !== 'string' || value.length !== 64 || !/^[0-9a-f]{64}$/.test(value)) return invalid();
  return value;
}

function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}

function timestamp(value: unknown): number {
  return integer(value, 1, MAX_TIMESTAMP);
}

function coordinate(value: unknown, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > maximum) return invalid();
  return value;
}

function title(value: unknown): string {
  if (typeof value !== 'string' || value.length > 400 || value.includes('\0')) return invalid();
  const characters = Array.from(value);
  if (characters.length > 200 || characters.some(character => {
    const code = character.codePointAt(0)!;
    return code >= 0xd800 && code <= 0xdfff;
  })) return invalid();
  return value;
}

function stopReason(value: unknown): NativeRideStopReason | null {
  if (value === null) return null;
  const reason = STOP_REASONS.find(candidate => candidate === value);
  return reason ?? invalid();
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') return invalid();
  return value;
}

function draft(value: unknown): NativeRideDraft {
  const source = object(value);
  const clientRideId = uuid(source.clientRideId);
  const startedAt = timestamp(source.startedAt);
  const stoppedAt = source.stoppedAt === null ? null : timestamp(source.stoppedAt);
  const updatedAt = timestamp(source.updatedAt);
  const reason = stopReason(source.stopReason);
  const revision = integer(source.revision);
  const isRecording = boolean(source.isRecording);
  const canUpload = boolean(source.canUpload);
  const uploadFrozen = boolean(source.uploadFrozen);
  if (updatedAt < startedAt || (stoppedAt !== null && (stoppedAt < startedAt || stoppedAt > updatedAt)) ||
      isRecording !== (stoppedAt === null) || (reason === null) !== isRecording) return invalid();
  if (!Array.isArray(source.path) || source.path.length > MAX_POINTS) return invalid();
  const path: NativeRidePoint[] = [];
  let previous = 0;
  for (const point of source.path) {
    if (!Array.isArray(point) || point.length !== 3) return invalid();
    const recordedAt = timestamp(point[2]);
    if (recordedAt < startedAt || recordedAt <= previous || recordedAt > (stoppedAt ?? updatedAt)) return invalid();
    path.push([coordinate(point[0], 90), coordinate(point[1], 180), recordedAt]);
    previous = recordedAt;
  }
  if (canUpload !== (stoppedAt !== null && stoppedAt > startedAt && path.length >= 2) ||
      (uploadFrozen && !canUpload) || (isRecording && path.length === MAX_POINTS)) return invalid();
  return {
    clientRideId, startedAt, stoppedAt, stopReason: reason, updatedAt, revision,
    title: title(source.title), path, isRecording, canUpload, uploadFrozen,
  };
}

export function validateRecordingInventory(value: unknown): NativeRideInventory {
  const source = object(value);
  if (Object.keys(source).length !== 3 || !Object.hasOwn(source, 'drafts') || !Object.hasOwn(source, 'canStart') ||
      !Object.hasOwn(source, 'canStartLocal') ||
      !Array.isArray(source.drafts) || source.drafts.length > MAX_NATIVE_RIDE_DRAFTS) return invalid();
  const canStart = boolean(source.canStart);
  const canStartLocal = boolean(source.canStartLocal);
  if (canStartLocal && !canStart) return invalid();
  const ids = new Set<string>();
  const drafts: NativeRideSummary[] = [];
  let active = 0;
  const keys = ['clientRideId', 'startedAt', 'stoppedAt', 'revision', 'title', 'uploadFrozen', 'pointCount'];
  for (const value of source.drafts) {
    const item = object(value);
    if (Object.keys(item).length !== keys.length || keys.some(key => !Object.hasOwn(item, key))) return invalid();
    const clientRideId = uuid(item.clientRideId);
    const startedAt = timestamp(item.startedAt);
    const stoppedAt = item.stoppedAt === null ? null : timestamp(item.stoppedAt);
    const revision = integer(item.revision);
    const rideTitle = title(item.title);
    const uploadFrozen = boolean(item.uploadFrozen);
    const pointCount = integer(item.pointCount, 0, MAX_POINTS);
    if (ids.has(clientRideId) || (stoppedAt !== null && stoppedAt < startedAt) ||
        (uploadFrozen && (stoppedAt === null || stoppedAt <= startedAt || pointCount < 2)) ||
        (stoppedAt === null && pointCount === MAX_POINTS)) return invalid();
    if (stoppedAt === null && ++active > 1) return invalid();
    ids.add(clientRideId);
    drafts.push(Object.freeze({ clientRideId, startedAt, stoppedAt, revision, title: rideTitle, uploadFrozen, pointCount }));
  }
  if (canStart && (active > 0 || drafts.length >= MAX_NATIVE_RIDE_DRAFTS)) return invalid();
  return Object.freeze({ drafts: Object.freeze(drafts), canStart, canStartLocal });
}

export function validateRecordingSnapshot(value: unknown): NativeRideSnapshot {
  const source = object(value);
  return { draft: source.draft === null ? null : draft(source.draft) };
}

export function createNativeRecordingBridge(transport: NativeRecordingTransport): NativeRecordingBridge {
  return {
    async isRecording(session) {
      const result = object(await transport.state(binding(session)));
      if (Object.keys(result).length !== 1 || !Object.hasOwn(result, 'isRecording')) return invalid();
      return boolean(result.isRecording);
    },
    async inventory(session) {
      return validateRecordingInventory(await transport.inventory(binding(session)));
    },
    async detail(session, rideId) {
      const expected = uuid(rideId);
      const result = object(await transport.detail(binding(session), expected));
      if (Object.keys(result).length !== 1 || !Object.hasOwn(result, 'draft')) return invalid();
      const snapshot = validateRecordingSnapshot(result);
      if (snapshot.draft && snapshot.draft.clientRideId !== expected) return invalid();
      return snapshot;
    },
    async status(session, previous) {
      const known = previous ? {
        clientRideId: uuid(previous.clientRideId),
        revision: integer(previous.revision),
      } : undefined;
      const result = object(await transport.status(binding(session), known));
      if (Object.hasOwn(result, 'unchanged')) {
        if (result.unchanged !== true || Object.keys(result).length !== 1 || !previous) return invalid();
        return { draft: previous };
      }
      if (Object.keys(result).length !== 1 || !Object.hasOwn(result, 'draft')) return invalid();
      return validateRecordingSnapshot(result);
    },
    async start(session, localOnly) {
      const result = object(await transport.start(binding(session), boolean(localOnly)));
      if (result.ready !== true) return invalid();
      return { ready: true, clientRideId: uuid(result.clientRideId), startedAt: timestamp(result.startedAt) };
    },
    async stop(session, rideId) {
      const result = object(await transport.stop(binding(session), uuid(rideId)));
      if (result.stopped !== true) return invalid();
    },
    async stopActive(session) {
      const result = object(await transport.stopActive(binding(session)));
      if (result.stopped !== true) return invalid();
    },
    async upload(session, rideId, revision, rideTitle) {
      const result = object(await transport.upload(binding(session), uuid(rideId), integer(revision), title(rideTitle)));
      const status = integer(result.status, 200, 599);
      if (status >= 300 && status < 400) return invalid();
      if (status === 201) return { status, savedRideId: integer(result.savedRideId, 1) };
      if (result.savedRideId !== null) return invalid();
      return { status, savedRideId: null };
    },
    async discard(session, rideId, revision) {
      const result = object(await transport.discard(binding(session), uuid(rideId), integer(revision)));
      if (result.discarded !== true) return invalid();
    },
  };
}
