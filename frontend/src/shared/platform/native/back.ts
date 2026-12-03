import { useLayoutEffect, useRef } from 'react';

type BackHandler = () => boolean;

interface Registration {
  readonly priority: number;
  readonly order: number;
  readonly handle: BackHandler;
}

const handlers = new Set<Registration>();
let nextOrder = 0;

export const NativeBackPriority = {
  screen: 10,
  overlay: 50,
  dialog: 100,
} as const;

export function registerNativeBackHandler(handle: BackHandler, priority: number): () => void {
  const registration = { handle, priority, order: nextOrder++ };
  handlers.add(registration);
  return () => { handlers.delete(registration); };
}

/** Called only by the trusted native navigation integration. */
export function dispatchNativeBack(): boolean {
  const ordered = [...handlers].sort((a, b) => b.priority - a.priority || b.order - a.order);
  for (const registration of ordered) {
    if (handlers.has(registration) && registration.handle()) return true;
  }
  return false;
}

export function useNativeBackHandler(enabled: boolean, handle: BackHandler, priority: number): void {
  const latest = useRef(handle);
  useLayoutEffect(() => { latest.current = handle; }, [handle]);
  useLayoutEffect(() => {
    if (!enabled) return;
    return registerNativeBackHandler(() => latest.current(), priority);
  }, [enabled, priority]);
}
