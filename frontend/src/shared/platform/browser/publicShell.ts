import { isNativePlatformRuntime } from '@/shared/platform';

let updateWaiting = false;
const listeners = new Set<() => void>();

export function getPublicShellUpdateWaiting(): boolean {
  return updateWaiting;
}

export function subscribeToPublicShellUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function dismissPublicShellUpdate(): void {
  if (!updateWaiting) return;
  updateWaiting = false;
  for (const listener of listeners) listener();
}

function announceUpdate(): void {
  if (updateWaiting) return;
  updateWaiting = true;
  for (const listener of listeners) listener();
}

/** Only the production public browser entry point may register this worker. */
export function installPublicShell(): void {
  if (!import.meta.env.PROD || isNativePlatformRuntime() || !window.isSecureContext || !('serviceWorker' in navigator)) return;
  const path = window.location.pathname;
  if (path === '/console' || path.startsWith('/console/')) return;
  void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then(registration => {
    function inspectWaiting(): void {
      if (registration.waiting && navigator.serviceWorker.controller) announceUpdate();
    }
    function observeInstalling(): void {
      const worker = registration.installing;
      if (!worker) return;
      const inspect = () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) announceUpdate();
        if (['installed', 'activated', 'redundant'].includes(worker.state)) worker.removeEventListener('statechange', inspect);
      };
      worker.addEventListener('statechange', inspect);
      inspect();
    }
    registration.addEventListener('updatefound', observeInstalling);
    observeInstalling();
    inspectWaiting();
    // Never send skipWaiting, claim a client, or reload on controllerchange.
    // All controlled tabs retain their current version until they close.
  }).catch(() => {
    // A failed installation must not prevent online use of the application.
  });
}
