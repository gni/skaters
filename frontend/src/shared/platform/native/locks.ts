import type { PlatformLocks } from '../contracts';

async function waitForTurn(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return previous;
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      previous,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** Serializes operations within one WebView. Not an interprocess lock. */
export function createLocalPlatformLocks(): PlatformLocks {
  const tails = new Map<string, Promise<void>>();

  return {
    isAvailable: () => true,
    async requestExclusive<T>(name: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      signal?.throwIfAborted();
      if (!name || name.length > 256) throw new Error('Invalid lock name');

      const previous = tails.get(name) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const tail = previous.then(() => gate);
      tails.set(name, tail);

      try {
        await waitForTurn(previous, signal);
        signal?.throwIfAborted();
        return await operation();
      } finally {
        release();
        void tail.then(() => {
          if (tails.get(name) === tail) tails.delete(name);
        });
      }
    },
  };
}
