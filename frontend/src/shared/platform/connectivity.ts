import { useSyncExternalStore } from 'react';

export type ConnectivityHint = 'offline' | 'possibly-online' | 'unknown';

export function getConnectivityHint(): ConnectivityHint {
  if (typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean') return 'unknown';
  return navigator.onLine ? 'possibly-online' : 'offline';
}

export function subscribeToConnectivity(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

export function useConnectivityHint(): ConnectivityHint {
  return useSyncExternalStore(subscribeToConnectivity, getConnectivityHint, () => 'unknown');
}
