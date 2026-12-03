import { useLayoutEffect } from 'react';
import { getConnectivityHint, isNativePlatformRuntime } from '@/shared/platform';
import { reportBrowserError } from './browser/errorReports';

const RELOAD_KEY = 'skaters:chunk-recovery:v1';
const RELOAD_WINDOW_MS = 60_000;
const blockers = new Set<symbol>();
const blockerListeners = new Set<() => void>();

export function subscribeToChunkReloadBlockers(listener: () => void): () => void {
  blockerListeners.add(listener);
  return () => { blockerListeners.delete(listener); };
}

function notifyBlockerChange(): void {
  for (const listener of blockerListeners) listener();
}
let reloading = false;
let updateDeferred = false;
const deferredListeners = new Set<() => void>();

export function subscribeToDeferredUpdate(listener: () => void): () => void {
  deferredListeners.add(listener);
  return () => { deferredListeners.delete(listener); };
}

export function getDeferredUpdate(): boolean {
  return updateDeferred;
}

function setDeferredUpdate(deferred: boolean): void {
  if (updateDeferred === deferred) return;
  updateDeferred = deferred;
  for (const listener of deferredListeners) listener();
}

export function dismissDeferredUpdate(): void {
  setDeferredUpdate(false);
}

export function isChunkReloadBlocked(): boolean {
  return blockers.size > 0;
}

export function useChunkReloadBlocker(blocked: boolean): void {
  useLayoutEffect(() => {
    if (!blocked) return;
    const token = Symbol();
    blockers.add(token);
    notifyBlockerChange();
    return () => { blockers.delete(token); notifyBlockerChange(); };
  }, [blocked]);
}

export function recoverChunkFailure(): boolean {
  if (isNativePlatformRuntime() || getConnectivityHint() === 'offline') return false;
  if (isChunkReloadBlocked()) {
    setDeferredUpdate(true);
    return false;
  }
  if (reloading) return true;
  try {
    const now = Date.now();
    const previous = sessionStorage.getItem(RELOAD_KEY);
    if (previous !== null) {
      const at = Number(previous);
      if (!Number.isSafeInteger(at) || at > now || now - at < RELOAD_WINDOW_MS) {
        setDeferredUpdate(true);
        return false;
      }
    }
    sessionStorage.setItem(RELOAD_KEY, String(now));
    if (sessionStorage.getItem(RELOAD_KEY) !== String(now)) return false;
    reloading = true;
    window.location.reload();
    return true;
  } catch {
    reloading = false;
    return false;
  }
}

export function installChunkRecovery(): () => void {
  if (isNativePlatformRuntime()) return () => undefined;
  const onPreloadError = (event: Event) => {
    reportBrowserError('chunk_failure');
    if (recoverChunkFailure()) event.preventDefault();
  };
  window.addEventListener('vite:preloadError', onPreloadError);
  return () => window.removeEventListener('vite:preloadError', onPreloadError);
}

export async function recoverableImport<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    reportBrowserError('chunk_failure');
    recoverChunkFailure();
    throw error;
  }
}
