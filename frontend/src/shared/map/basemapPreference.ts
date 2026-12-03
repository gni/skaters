import { useSyncExternalStore } from 'react';
import type { OfflineMapPackage } from '@/shared/platform/native/offlineMaps';

// Document-scoped preference. Never persisted, uploaded or inferred from GPS.
let selected: OfflineMapPackage | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot(): OfflineMapPackage | null {
  return selected;
}

export function selectBasemap(entry: OfflineMapPackage | null): void {
  if (selected === entry) return;
  selected = entry;
  for (const listener of listeners) listener();
}

export function useBasemapPreference(): OfflineMapPackage | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
