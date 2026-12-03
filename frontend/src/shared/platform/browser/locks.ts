import type { PlatformLocks } from '../contracts';

export const browserLocks: PlatformLocks = {
  isAvailable() {
    return typeof navigator !== 'undefined' && Boolean(navigator.locks);
  },

  async requestExclusive<T>(name: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (!this.isAvailable()) throw new Error('Exclusive platform locks are unavailable');
    return navigator.locks.request(name, { mode: 'exclusive', ...(signal ? { signal } : {}) }, () => operation());
  },
};
