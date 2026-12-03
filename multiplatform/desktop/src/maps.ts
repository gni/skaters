import { invoke, isTauri } from '@tauri-apps/api/core';
import type { NativeMapBridge } from '../../../frontend/src/shared/platform/native/maps';

function requireDesktop(): void {
  if (!isTauri()) throw new Error('Desktop native runtime unavailable');
}

export const desktopMapBridge: NativeMapBridge = {
  async tile(z, x, y, signal) {
    signal?.throwIfAborted();
    requireDesktop();
    const result = await invoke<string>('skaters_map_tile', { z, x, y });
    signal?.throwIfAborted();
    return result;
  },
  async request(operation, query, signal) {
    signal?.throwIfAborted();
    requireDesktop();
    const result = await invoke<{ status: number; body: string }>('skaters_map_geocode', { operation, query });
    signal?.throwIfAborted();
    return result;
  },
};
