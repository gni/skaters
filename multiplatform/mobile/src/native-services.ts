import { Capacitor, registerPlugin } from '@capacitor/core';
import type { NativeApiRequest, NativeApiResponse } from '../../../frontend/src/shared/platform/native/contracts';
import type { GeocoderOperation } from '../../../frontend/src/shared/platform/contracts';
import type { MobileNativeServices } from './runtime';
import type { ExternalDestination } from '../../../frontend/src/shared/platform/native/externalLinks';
import { getMobilePlatform } from './app-events';
import { requestPreciseRidePermission } from './location';
import { createNativeRecordingBridge } from '../../../frontend/src/shared/platform/native/recordingAdapter';
import { createOfflineMapBridge, type OfflineMapRequest } from '../../../frontend/src/shared/platform/native/offlineMapBridge';
import { createNativeLocationSocketAdapter } from '../../../frontend/src/shared/platform/native/locationSocketAdapter';
import type { NativeLocationSocketRequest } from '../../../frontend/src/shared/platform/native/locationSocketProtocol';

interface SecureNativePlugin {
  initialize(): Promise<{ platform: 'android' | 'ios'; protocolVersion: number; ready: boolean; recordingEnabled?: boolean; offlineMapsEnabled?: boolean; liveLocationEnabled?: boolean }>;
  offlineMapRequest(options: { request: OfflineMapRequest }): Promise<unknown>;
  locationSocketRequest(options: { request: NativeLocationSocketRequest }): Promise<unknown>;
  recordingNotificationPermission(): Promise<{ granted: boolean }>;
  openRecordingBatterySettings?(): Promise<{ opened: boolean }>;
  recordingStatus(options: { binding: string }): Promise<unknown>;
  recordingStatusIfChanged(options: { binding: string; clientRideId: string; revision: number }): Promise<unknown>;
  recordingState(options: { binding: string }): Promise<unknown>;
  recordingInventory(options: { binding: string }): Promise<unknown>;
  recordingDetail(options: { binding: string; clientRideId: string }): Promise<unknown>;
  recordingStart(options: { binding: string; localOnly: boolean }): Promise<unknown>;
  recordingStop(options: { binding: string; clientRideId: string }): Promise<unknown>;
  recordingStopActive(options: { binding: string }): Promise<unknown>;
  recordingUpload(options: { binding: string; clientRideId: string; revision: number; title: string }): Promise<unknown>;
  recordingDiscard(options: { binding: string; clientRideId: string; revision: number; confirmed: true }): Promise<unknown>;
  apiRequest(options: { request: NativeApiRequest }): Promise<NativeApiResponse>;
  mapTile(options: { z: number; x: number; y: number }): Promise<{ encoded: string }>;
  openExternal(options: { destination: ExternalDestination }): Promise<void>;
  mapGeocode(options: { operation: GeocoderOperation; query: string }): Promise<{ status: number; body: string }>;
}

const PLUGIN_NAME = 'SkatersNative';
const native = registerPlugin<SecureNativePlugin>(PLUGIN_NAME);

export function createMobileNativeServices(): MobileNativeServices {
  let state: 'new' | 'initializing' | 'ready' | 'closed' = 'new';
  let recordingEnabled = false;
  let offlineMapsEnabled = false;
  let liveLocationEnabled = false;

  function requireReady(signal?: AbortSignal): void {
    signal?.throwIfAborted();
    if (state !== 'ready') throw new Error('Secure native services unavailable');
  }

  const locationSocket = createNativeLocationSocketAdapter({
    async request(request) {
      requireReady();
      if (!liveLocationEnabled) throw new Error('Native live location unavailable');
      const result = await native.locationSocketRequest({ request });
      requireReady();
      return result;
    },
  });

  return {
    locationSocket,
    isLiveLocationEnabled() {
      requireReady();
      return liveLocationEnabled;
    },
    async initialize() {
      if (state !== 'new') throw new Error('Native services already initialized');
      state = 'initializing';
      try {
        const platform = getMobilePlatform();
        if (!Capacitor.isPluginAvailable(PLUGIN_NAME)) throw new Error('Secure native plugin unavailable');
        const result = await native.initialize();
        if (result?.ready !== true || result.platform !== platform || result.protocolVersion !== 1) {
          throw new Error('Incompatible native service');
        }
        if (state !== 'initializing') throw new Error('Native startup cancelled');
        if (result.recordingEnabled !== undefined && typeof result.recordingEnabled !== 'boolean') {
          throw new Error('Invalid recording capability');
        }
        if (result.offlineMapsEnabled !== undefined && typeof result.offlineMapsEnabled !== 'boolean') {
          throw new Error('Invalid offline map capability');
        }
        if (result.liveLocationEnabled !== undefined && typeof result.liveLocationEnabled !== 'boolean') {
          throw new Error('Invalid live location capability');
        }
        recordingEnabled = result.recordingEnabled === true;
        offlineMapsEnabled = result.offlineMapsEnabled === true;
        liveLocationEnabled = result.liveLocationEnabled === true;
        state = 'ready';
      } catch (error) {
        state = 'closed';
        throw error;
      }
    },
    api: {
      async send(request, signal) {
        requireReady(signal);
        const response = await native.apiRequest({ request });
        requireReady(signal);
        return response;
      },
    },
    maps: {
      async tile(z, x, y, signal) {
        requireReady(signal);
        const result = await native.mapTile({ z, x, y });
        requireReady(signal);
        return result.encoded;
      },
      async request(operation, query, signal) {
        requireReady(signal);
        const result = await native.mapGeocode({ operation, query });
        requireReady(signal);
        return result;
      },
    },
    isOfflineMapsEnabled() {
      requireReady();
      return offlineMapsEnabled;
    },
    offlineMaps: createOfflineMapBridge({
      async request(request) {
        requireReady();
        if (!offlineMapsEnabled) throw new Error('Native offline maps unavailable');
        const result = await native.offlineMapRequest({ request });
        requireReady();
        return result;
      },
    }),
    isRecordingEnabled() {
      requireReady();
      return recordingEnabled;
    },
    async openRecordingBatterySettings() {
      requireReady();
      if (!recordingEnabled || getMobilePlatform() !== 'android' || !native.openRecordingBatterySettings) return false;
      try {
        const result = await native.openRecordingBatterySettings();
        requireReady();
        return result?.opened === true;
      } catch { return false; }
    },
    async requestRecordingPermissions() {
      requireReady();
      if (!recordingEnabled) throw new Error('Native recording unavailable');
      await requestPreciseRidePermission();
      requireReady();
      if (getMobilePlatform() === 'android') {
        const permission = await native.recordingNotificationPermission();
        requireReady();
        if (permission?.granted !== true) throw new Error('Recording notification permission required');
      }
    },
    recording: createNativeRecordingBridge({
      async inventory(binding) {
        requireReady();
        const result = await native.recordingInventory({ binding });
        requireReady();
        return result;
      },
      async detail(binding, clientRideId) {
        requireReady();
        const result = await native.recordingDetail({ binding, clientRideId });
        requireReady();
        return result;
      },
      async state(binding) {
        requireReady();
        const result = await native.recordingState({ binding });
        requireReady();
        return result;
      },
      async status(binding, known) {
        requireReady();
        const result = known
          ? await native.recordingStatusIfChanged({ binding, clientRideId: known.clientRideId, revision: known.revision })
          : await native.recordingStatus({ binding });
        requireReady();
        return result;
      },
      async start(binding, localOnly) {
        requireReady();
        const result = await native.recordingStart({ binding, localOnly });
        requireReady();
        return result;
      },
      async stop(binding, clientRideId) {
        requireReady();
        const result = await native.recordingStop({ binding, clientRideId });
        requireReady();
        return result;
      },
      async stopActive(binding) {
        requireReady();
        const result = await native.recordingStopActive({ binding });
        requireReady();
        return result;
      },
      async upload(binding, clientRideId, revision, title) {
        requireReady();
        const result = await native.recordingUpload({ binding, clientRideId, revision, title });
        requireReady();
        return result;
      },
      async discard(binding, clientRideId, revision) {
        requireReady();
        const result = await native.recordingDiscard({ binding, clientRideId, revision, confirmed: true });
        requireReady();
        return result;
      },
    }),
    async openExternal(destination) {
      requireReady();
      await native.openExternal({ destination });
    },
    async dispose() {
      locationSocket.dispose();
      state = 'closed';
      // Do not revoke a valid persistent session during ordinary UI teardown.
    },
  };
}
