const MAX_URL_LENGTH = 1024;
const MAX_PARK_ID = 2147483647;

export const MAX_PUBLIC_SESSION_STOPS = 6;

let navigationDeferred = false;
const navigationListeners = new Set<() => void>();

export function getPublicLinkNavigationDeferred(): boolean {
  return navigationDeferred;
}

export function subscribeToPublicLinkNavigation(listener: () => void): () => void {
  navigationListeners.add(listener);
  return () => { navigationListeners.delete(listener); };
}

function setPublicLinkNavigationDeferred(value: boolean): void {
  if (navigationDeferred === value) return;
  navigationDeferred = value;
  for (const listener of navigationListeners) listener();
}

export function notifyPublicLinkNavigationDeferred(): void {
  setPublicLinkNavigationDeferred(true);
}

export function dismissPublicLinkNavigationDeferred(): void {
  setPublicLinkNavigationDeferred(false);
}

export type NativePublicLink = { kind: 'park'; ids: [number]; destination: string } | { kind: 'session'; ids: number[]; destination: string };

function parseId(value: string): number | null {
  if (!/^[1-9][0-9]{0,9}$/.test(value)) return null;
  const id = Number(value);
  return id <= MAX_PARK_ID ? id : null;
}

/** Accept only an explicitly configured public HTTPS origin. */
export function parseNativePublicOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH || /[\s\u0000-\u001f\u007f\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !url.hostname) return null;
    if (value !== url.origin && value !== `${url.origin}/`) return null;
    return url.origin;
  } catch { return null; }
}

/** Retain only validated public navigation intent during authentication. */
export function publicLinkSearch(search: string): string {
  if (!search || !search.startsWith('?')) return '';
  const origin = 'https://public-link.invalid';
  const link = parseNativePublicLink(`${origin}/${search}`, origin);
  return link ? link.destination.slice(1) : '';
}

/** Parse a complete incoming native link without accepting arbitrary routes. */
export function parseNativePublicLink(value: unknown, configuredOrigin: unknown, maxSessionStops = MAX_PUBLIC_SESSION_STOPS): NativePublicLink | null {
  const origin = parseNativePublicOrigin(configuredOrigin);
  if (!origin || typeof value !== 'string' || value.length > MAX_URL_LENGTH || !Number.isSafeInteger(maxSessionStops) || maxSessionStops < 1 || maxSessionStops > MAX_PUBLIC_SESSION_STOPS) return null;
  if (!value.startsWith(`${origin}/?`) || /[\s\u0000-\u001f\u007f\\#]/.test(value)) return null;
  // Match the raw query before URL normalization. Encoded paths, credentials,
  // extra keys, duplicate parameters and fragments are not accepted.
  const query = value.slice(origin.length + 2);
  const match = /^(park|session)=([1-9][0-9]{0,9}(?:(?:,|%2[cC])[1-9][0-9]{0,9})*)$/.exec(query);
  if (!match) return null;
  const ids = match[2].split(/,|%2[cC]/).map(parseId);
  if (ids.some(id => id === null) || new Set(ids).size !== ids.length) return null;
  const validated = ids as number[];
  if (match[1] === 'park') {
    if (validated.length !== 1) return null;
    return { kind: 'park', ids: [validated[0]], destination: `/?park=${validated[0]}` };
  }
  if (validated.length > maxSessionStops) return null;
  return { kind: 'session', ids: validated, destination: `/?session=${validated.join(',')}` };
}
