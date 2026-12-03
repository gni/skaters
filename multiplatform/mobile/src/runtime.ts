import { startNativeApplication } from '../../../frontend/src/app/nativeBootstrap';
import type { NativeApiBridge } from '../../../frontend/src/shared/platform/native/contracts';
import type { NativeRecordingBridge } from '../../../frontend/src/shared/platform/native/recording';
import type { OfflineMapBridge } from '../../../frontend/src/shared/platform/native/offlineMapBridge';
import type { LocationSocketTransport } from '../../../frontend/src/shared/platform/locationSocket';
import { createNativeApiTransport } from '../../../frontend/src/shared/platform/native/network';
import { createNativeForegroundLocation } from '../../../frontend/src/shared/platform/native/location';
import { createNativeLifecycle } from '../../../frontend/src/shared/platform/native/lifecycle';
import { createLocalPlatformLocks } from '../../../frontend/src/shared/platform/native/locks';
import { createNativeMapServices, type NativeMapBridge } from '../../../frontend/src/shared/platform/native/maps';
import { getMobilePlatform, getAppActive, subscribeAppActivity, subscribeAppBackground, subscribeAndroidBack, getLaunchUrl, subscribeAppUrlOpen, getInstalledAppVersion } from './app-events';
import { createMobileKeyboard } from './keyboard';
import { mobileLocationBridge } from './location';
import { installNativeExternalLinks, type ExternalDestination } from '../../../frontend/src/shared/platform/native/externalLinks';

export interface MobileNativeServices {
  readonly api: NativeApiBridge;
  readonly maps: NativeMapBridge;
  readonly recording: NativeRecordingBridge;
  readonly offlineMaps: OfflineMapBridge;
  readonly locationSocket: LocationSocketTransport;
  isLiveLocationEnabled(): boolean;
  isOfflineMapsEnabled(): boolean;
  isRecordingEnabled(): boolean;
  requestRecordingPermissions(): Promise<void>;
  openRecordingBatterySettings?(): Promise<boolean>;
  openExternal(destination: ExternalDestination): Promise<void>;
  /** Verify secure storage and restricted API and map networking. */
  initialize(): Promise<void>;
  dispose(): Promise<void>;
}

export async function startMobileApplication(container: HTMLElement, services: MobileNativeServices): Promise<{ dispose(): Promise<void> }> {
  const platform = getMobilePlatform();
  const cleanup: Array<() => Promise<void>> = [];
  let disposed = false;

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    let failed = false;
    for (const release of cleanup.reverse()) {
      try { await release(); } catch { failed = true; }
    }
    cleanup.length = 0;
    if (failed) throw new Error('Mobile application cleanup failed');
  }

  try {
    cleanup.push(() => services.dispose());
    // Never mount the application with an insecure or incomplete transport.
    await services.initialize();
    const lifecycle = await createNativeLifecycle({ getAppActive, subscribeAppActivity, subscribeAppBackground });
    cleanup.push(() => lifecycle.dispose());
    const keyboard = await createMobileKeyboard();
    cleanup.push(() => keyboard.dispose());

    const releaseLinks = installNativeExternalLinks(destination => services.openExternal(destination));
    cleanup.push(async () => { releaseLinks(); });

    const recording = services.isRecordingEnabled() ? Object.freeze({
      bridge: services.recording,
      requestPermissions: () => services.requestRecordingPermissions(),
      ...(platform === 'android' && services.openRecordingBatterySettings ? {
        openBatterySettings: () => services.openRecordingBatterySettings!(),
      } : {}),
    }) : undefined;

    const offlineMaps = services.isOfflineMapsEnabled() ? services.offlineMaps : undefined;
    const locationSocket = services.isLiveLocationEnabled() ? services.locationSocket : undefined;
    const installedVersion = await getInstalledAppVersion().catch(() => null);
    const application = await startNativeApplication(container, {
      platform,
      installedVersion,
      location: createNativeForegroundLocation(mobileLocationBridge),
      apiRequest: createNativeApiTransport(services.api),
      mapServices: createNativeMapServices(services.maps),
      locks: createLocalPlatformLocks(),
      lifecycle: lifecycle.lifecycle,
      backgroundRideRecording: recording !== undefined,
      ...(recording ? { recording } : {}),
      ...(offlineMaps ? { offlineMaps } : {}),
      ...(locationSocket ? { locationSocket } : {}),
    }, {
      dismissKeyboard: () => keyboard.dismiss(),
      subscribeBack: subscribeAndroidBack,
    getLaunchUrl,
    subscribeUrlOpen: subscribeAppUrlOpen,
    });
    cleanup.push(() => application.dispose());
    return { dispose };
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}
