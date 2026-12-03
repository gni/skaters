import {
  type OfflineMapCatalog,
  type OfflineMapPackage,
  MAX_OFFLINE_PACKAGE_BYTES,
  MAX_OFFLINE_STORAGE_BYTES,
  validateOfflineMapCatalog,
  validateOfflineMapPackage,
  xyzToTmsRow,
} from './offlineMaps';
import { validateOfflineParks, type OfflinePark } from './offlineParks';

export type OfflineMapRequest =
  | { operation: 'catalog' }
  | { operation: 'installed' }
  | { operation: 'install'; id: string; version: number; sha256: string; sizeBytes: number; allowMetered: boolean }
  | { operation: 'progress' }
  | { operation: 'cancel'; transferId: string }
  | { operation: 'remove'; id: string; version: number; confirmed: true }
  | { operation: 'tile'; id: string; version: number; sha256: string; z: number; x: number; y: number }
  | { operation: 'parks'; id: string; version: number; sha256: string };

export interface OfflineMapProgress {
  readonly transferId: string;
  readonly regionId: string;
  readonly version: number;
  readonly receivedBytes: number;
  readonly totalBytes: number;
  readonly publishing: boolean;
}

export interface OfflineMapTransport {
  request(request: OfflineMapRequest): Promise<unknown>;
}

export interface OfflineMapBridge {
  catalog(): Promise<OfflineMapCatalog>;
  installed(): Promise<OfflineMapCatalog>;
  install(entry: OfflineMapPackage, allowMetered: boolean): Promise<OfflineMapPackage>;
  progress(): Promise<OfflineMapProgress | null>;
  cancel(transferId: string): Promise<boolean>;
  remove(id: string, version: number, confirmed: true): Promise<void>;
  tile(entry: OfflineMapPackage, z: number, x: number, y: number, signal?: AbortSignal): Promise<string | null>;
  parks(entry: OfflineMapPackage, signal?: AbortSignal): Promise<readonly OfflinePark[] | null>;
}

const MAX_ENCODED_TILE_LENGTH = Math.ceil(512 * 1024 / 3) * 4;

function invalid(): never {
  throw new Error('Invalid offline map bridge response or request');
}

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || keys.some(key => !Object.hasOwn(result, key))) return invalid();
  return result;
}

function regionId(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 64 ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value) || /[^a-z0-9-]/.test(value) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value)) return invalid();
  return value;
}

function transferId(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) return invalid();
  return value;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}

function version(value: unknown): number { return integer(value, 1, 2147483647); }

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') return invalid();
  return value;
}

function validateProgress(value: unknown): OfflineMapProgress | null {
  if (value === null) return null;
  const data = object(value, ['transferId', 'regionId', 'version', 'receivedBytes', 'totalBytes', 'publishing']);
  const totalBytes = integer(data.totalBytes, 4096, MAX_OFFLINE_PACKAGE_BYTES);
  const receivedBytes = integer(data.receivedBytes, 0, totalBytes);
  const publishing = boolean(data.publishing);
  if (publishing && receivedBytes !== totalBytes) return invalid();
  return Object.freeze({
    transferId: transferId(data.transferId), regionId: regionId(data.regionId),
    version: version(data.version), receivedBytes, totalBytes, publishing,
  });
}

function validateEncodedTile(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length < 44 || value.length > MAX_ENCODED_TILE_LENGTH ||
      value.length % 4 !== 0 || !value.startsWith('iVBORw0KGgo') || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return invalid();
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const decodedBytes = value.length / 4 * 3 - padding;
  if (decodedBytes < 33 || decodedBytes > 512 * 1024) return invalid();
  // Native code validates the PNG bytes. Only bounded base64 crosses the bridge.
  return value;
}

export function createOfflineMapBridge(transport: OfflineMapTransport): OfflineMapBridge {
  return Object.freeze<OfflineMapBridge>({
    async catalog() {
      const response = object(await transport.request({ operation: 'catalog' }), ['catalog']);
      return validateOfflineMapCatalog(response.catalog);
    },
    async installed() {
      const response = object(await transport.request({ operation: 'installed' }), ['catalog']);
      const catalog = validateOfflineMapCatalog(response.catalog);
      if (catalog.packages.reduce((total, entry) => total + entry.sizeBytes, 0) > MAX_OFFLINE_STORAGE_BYTES) return invalid();
      return catalog;
    },
    async install(entry, allowMetered) {
      const expected = validateOfflineMapPackage(entry);
      const request = { operation: 'install' as const, id: expected.id, version: expected.version, sha256: expected.sha256, sizeBytes: expected.sizeBytes, allowMetered: boolean(allowMetered) };
      const response = object(await transport.request(request), ['package']);
      const result = validateOfflineMapPackage(response.package);
      if (result.id !== request.id || result.version !== request.version ||
          result.sha256 !== request.sha256 || result.sizeBytes !== request.sizeBytes) return invalid();
      return result;
    },
    async progress() {
      const response = object(await transport.request({ operation: 'progress' }), ['progress']);
      return validateProgress(response.progress);
    },
    async cancel(id) {
      const response = object(await transport.request({ operation: 'cancel', transferId: transferId(id) }), ['cancelled']);
      return boolean(response.cancelled);
    },
    async remove(id, requestedVersion, confirmed) {
      if (confirmed !== true) return invalid();
      const response = object(await transport.request({ operation: 'remove', id: regionId(id), version: version(requestedVersion), confirmed }), ['removed']);
      if (response.removed !== true) return invalid();
    },
    async parks(entry, signal) {
      signal?.throwIfAborted();
      const expected = validateOfflineMapPackage(entry);
      const response = object(await transport.request({ operation: 'parks', id: expected.id, version: expected.version, sha256: expected.sha256 }), ['parks']);
      signal?.throwIfAborted();
      return validateOfflineParks(response.parks, expected);
    },
    async tile(entry, z, x, y, signal) {
      signal?.throwIfAborted();
      xyzToTmsRow(z, x, y);
      const expected = validateOfflineMapPackage(entry);
      const response = object(await transport.request({ operation: 'tile', id: expected.id, version: expected.version, sha256: expected.sha256, z, x, y }), ['encoded']);
      signal?.throwIfAborted();
      return validateEncodedTile(response.encoded);
    },
  });
}
