import { invoke, isTauri } from '@tauri-apps/api/core';
import type { NativeApiBridge, NativeApiResponse } from '../../../frontend/src/shared/platform/native/contracts';

/** Each bridge belongs to exactly one native document attachment. */
export function createDesktopApiBridge(generation: number): NativeApiBridge {
  if (!Number.isInteger(generation) || generation < 1 || generation > 0xffffffff) {
    throw new Error('Invalid desktop session generation');
  }
  return Object.freeze<NativeApiBridge>({
    async send(request, signal) {
      signal?.throwIfAborted();
      if (!isTauri()) throw new Error('Desktop native runtime is unavailable');

      // Native credential processing finishes after dispatch, even if JS stops waiting.
      const response = await invoke<NativeApiResponse>('skaters_api_request', { request, generation });
      signal?.throwIfAborted();
      return response;
    },
  });
}
