import { invoke, isTauri } from '@tauri-apps/api/core';
import { startNativeApplication } from '../../../frontend/src/app/nativeBootstrap';
import { createNativeApiTransport } from '../../../frontend/src/shared/platform/native/network';
import { createNativeMapServices } from '../../../frontend/src/shared/platform/native/maps';
import { createNativeForegroundLocation } from '../../../frontend/src/shared/platform/native/location';
import { createLocalPlatformLocks } from '../../../frontend/src/shared/platform/native/locks';
import { desktopLifecycle } from './lifecycle';
import { createDesktopApiBridge } from './network';
import { createOfflineMapBridge } from '../../../frontend/src/shared/platform/native/offlineMapBridge';
import { createNativeLocationSocketAdapter } from '../../../frontend/src/shared/platform/native/locationSocketAdapter';
import { desktopMapBridge } from './maps';
import { installNativeExternalLinks } from '../../../frontend/src/shared/platform/native/externalLinks';

export async function startDesktopApplication(container: HTMLElement) {
  if (!isTauri()) throw new Error('Desktop native runtime unavailable');
  const startup = await invoke<unknown>('skaters_native_ready');
  if (!startup || typeof startup !== 'object' || Array.isArray(startup) ||
      !('platform' in startup) || !('generation' in startup)) {
    throw new Error('Invalid desktop startup response');
  }
  const { platform, generation } = startup;
  if (platform !== 'windows' && platform !== 'macos' && platform !== 'linux') {
    throw new Error('Unsupported desktop platform');
  }
  if (typeof generation !== 'number' || !Number.isInteger(generation) || generation < 1 || generation > 0xffffffff) {
    throw new Error('Invalid desktop session generation');
  }
  const apiBridge = createDesktopApiBridge(generation);
  const offlineEnabled = 'offlineMapsEnabled' in startup ? startup.offlineMapsEnabled : undefined;
  if (offlineEnabled !== undefined && typeof offlineEnabled !== 'boolean') {
    throw new Error('Invalid desktop offline map capability');
  }
  const offlineMaps = offlineEnabled === true ? createOfflineMapBridge({
    async request(request) {
      if (!isTauri()) throw new Error('Desktop native runtime unavailable');
      return invoke<unknown>('skaters_offline_map_request', { request });
    },
  }) : undefined;

  const liveLocationEnabled = 'liveLocationEnabled' in startup ? startup.liveLocationEnabled : undefined;
  if (liveLocationEnabled !== undefined && typeof liveLocationEnabled !== 'boolean') {
    throw new Error('Invalid desktop live location capability');
  }
  const locationSocket = liveLocationEnabled === true ? createNativeLocationSocketAdapter({
    async request(request) {
      if (!isTauri()) throw new Error('Desktop native runtime unavailable');
      if (request.operation !== 'open' && request.operation !== 'poll' && request.operation !== 'close') {
        throw new Error('Desktop live location is receive-only');
      }
      return invoke<unknown>('skaters_location_socket_request', { generation, request });
    },
  }) : undefined;

  const location = createNativeForegroundLocation({
    isAvailable: () => false,
    async getCurrentPosition() { throw { code: 2 }; },
    async watchPosition() { throw { code: 2 }; },
  });

  const installedVersion = 'installedVersion' in startup && typeof startup.installedVersion === 'string' ? startup.installedVersion : null;
  const application = await startNativeApplication(container, {
    platform,
    installedVersion,
    location,
    apiRequest: createNativeApiTransport(apiBridge),
    ...(offlineMaps ? { offlineMaps } : {}),
    ...(locationSocket ? { locationSocket } : {}),
    mapServices: createNativeMapServices(desktopMapBridge),
    locks: createLocalPlatformLocks(),
    lifecycle: desktopLifecycle,
    backgroundRideRecording: false,
  }, {
    dismissKeyboard: () => false,
  }).catch(error => {
    locationSocket?.dispose();
    throw error;
  });
  const releaseLinks = installNativeExternalLinks(destination =>
    invoke<void>('skaters_open_external', { destination }));
  return {
    async dispose() {
      try {
        releaseLinks();
        await application.dispose();
      } finally {
        locationSocket?.dispose();
      }
    },
  };
}
