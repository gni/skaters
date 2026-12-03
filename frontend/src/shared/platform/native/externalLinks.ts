export type ExternalDestination =
  | { kind: 'openstreetmap_copyright' | 'leaflet' }
  | { kind: 'park_map' | 'park_directions'; latitude: number; longitude: number };

function coordinates(latitude: string | null, longitude: string | null) {
  if (!latitude?.trim() || !longitude?.trim()) return null;
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { latitude: lat, longitude: lon };
}

function parseDestination(url: URL): ExternalDestination | null {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (url.href === 'https://www.openstreetmap.org/copyright') return { kind: 'openstreetmap_copyright' };
  if (url.href === 'https://leafletjs.com/') return { kind: 'leaflet' };

  const params = url.searchParams;
  const keys = [...params.keys()].sort().join(',');
  if (url.hostname === 'www.openstreetmap.org' && url.pathname === '/' && keys === 'mlat,mlon') {
    const point = coordinates(params.get('mlat'), params.get('mlon'));
    return point ? { kind: 'park_map', ...point } : null;
  }
  if (!url.hash && url.hostname === 'www.google.com' && url.pathname === '/maps/dir/' && params.get('api') === '1' &&
      (keys === 'api,destination' || (keys === 'api,destination,travelmode' && params.get('travelmode') === 'walking'))) {
    const parts = params.get('destination')?.split(',');
    if (parts?.length !== 2) return null;
    const point = coordinates(parts[0], parts[1]);
    return point ? { kind: 'park_directions', ...point } : null;
  }
  if (!url.hash && url.hostname === 'maps.apple.com' && url.pathname === '/' &&
      (keys === 'daddr' || (keys === 'daddr,dirflg' && params.get('dirflg') === 'w'))) {
    const parts = params.get('daddr')?.split(',');
    if (parts?.length !== 2) return null;
    const point = coordinates(parts[0], parts[1]);
    return point ? { kind: 'park_directions', ...point } : null;
  }
  return null;
}

let externalLinkFailed = false;
const errorListeners = new Set<() => void>();

export function subscribeToExternalLinkError(listener: () => void): () => void {
  errorListeners.add(listener);
  return () => { errorListeners.delete(listener); };
}

export function getExternalLinkError(): boolean {
  return externalLinkFailed;
}

function setExternalLinkError(failed: boolean): void {
  if (externalLinkFailed === failed) return;
  externalLinkFailed = failed;
  for (const listener of errorListeners) listener();
}

export function dismissExternalLinkError(): void {
  setExternalLinkError(false);
}

export function installNativeExternalLinks(open: (destination: ExternalDestination) => Promise<void>): () => void {
  let pending = false;
  let active = true;
  function handle(event: MouseEvent): void {
    if (!active || !event.isTrusted || event.defaultPrevented || (event.type === 'auxclick' && event.button !== 1)) return;
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!(anchor instanceof HTMLAnchorElement)) return;
    let url: URL;
    try { url = new URL(anchor.href); } catch { return; }
    if (!['http:', 'https:'].includes(url.protocol) || url.origin === window.location.origin) return;
    event.preventDefault();
    const destination = parseDestination(url);
    if (!destination || pending) return;
    pending = true;
    dismissExternalLinkError();
    void Promise.resolve().then(() => open(destination)).catch(() => {
      if (!active) return;
      setExternalLinkError(true);
    }).finally(() => { pending = false; });
  }
  document.addEventListener('click', handle, true);
  document.addEventListener('auxclick', handle, true);
  return () => {
    active = false;
    document.removeEventListener('click', handle, true);
    document.removeEventListener('auxclick', handle, true);
  };
}
