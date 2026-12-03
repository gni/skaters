/* Generated into the public build only. Never cache runtime API responses. */
const CACHE_PREFIX = 'skaters-public-shell-v1-';
const CACHE_NAME = CACHE_PREFIX + SHELL_VERSION;
const OWNED_CACHE = /^skaters-public-shell-v1-[a-f0-9]{32}$/;
const PUBLIC_ROUTES = new Set([
  '/', '/freeride', '/logbook', '/crew', '/profile', '/login',
  '/privacy', '/terms', '/legal',
]);
const staticPaths = new Set(SHELL_MANIFEST.map(item => item.path));
const shellUrl = new URL('/index.html', self.location.origin).href;

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readVerifiedArtifact(response, item) {
  if (!Number.isSafeInteger(item.bytes) || item.bytes < 0 || item.bytes > 12 * 1024 * 1024) throw new Error('Invalid public shell size');
  if (!response.body) throw new Error('Missing public shell body');
  const reader = response.body.getReader();
  const bytes = new Uint8Array(item.bytes);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.byteLength - offset) throw new Error('Public shell size mismatch');
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== bytes.byteLength || hex(await crypto.subtle.digest('SHA-256', bytes)) !== item.sha256) throw new Error('Public shell integrity mismatch');
    return bytes;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function installShell() {
  // Every stored byte must match a build-time public artifact. A proxy serving
  // a login page, personalized HTML or an unexpected redirect fails closed.
  const cache = await caches.open(CACHE_NAME);
  try {
    for (const item of SHELL_MANIFEST) {
      const url = new URL(item.path, self.location.origin).href;
      const request = new Request(url, { method: 'GET', credentials: 'omit', cache: 'reload', redirect: 'error' });
      const response = await fetch(request);
      if (!response.ok || response.type !== 'basic' || response.redirected || response.url !== url) throw new Error('Public shell fetch failed');
      const vary = (response.headers.get('Vary') || '').toLowerCase().split(',').map(value => value.trim());
      if (vary.some(value => value === '*' || value === 'cookie' || value === 'authorization')) throw new Error('Personalized public shell response');
      if (/(?:^|,)\s*private(?:\s*=|\s*,|\s*$)/i.test(response.headers.get('Cache-Control') || '')) throw new Error('Private public shell response');
      const bytes = await readVerifiedArtifact(response, item);
      // Retain security and content-type headers without copying arbitrary
      // response metadata or obsolete compressed-body lengths.
      const headers = new Headers();
      for (const name of ['Content-Type', 'Content-Security-Policy', 'Content-Security-Policy-Report-Only', 'Referrer-Policy', 'Permissions-Policy', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy', 'Cross-Origin-Resource-Policy', 'X-Content-Type-Options', 'X-Frame-Options']) {
        const value = response.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      await cache.put(new Request(url, { credentials: 'omit' }), new Response(bytes, { status: 200, headers }));
    }
  } catch (error) {
    await caches.delete(CACHE_NAME);
    throw error;
  }
}

self.addEventListener('install', event => {
  event.waitUntil(installShell());
  // Deliberately no skipWaiting(): the old worker remains in charge until its
  // controlled tabs have gone away, even if an update is already downloaded.
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (OWNED_CACHE.test(name) && name !== CACHE_NAME) await caches.delete(name);
    }
  })());
  // No clients.claim(), messages that reload clients, or forced navigation.
});

async function isPrivateClient(clientId) {
  if (!clientId) return false;
  const client = await self.clients.get(clientId);
  if (!client) return false;
  const path = new URL(client.url).pathname;
  return path === '/console' || path.startsWith('/console/');
}

async function staticResponse(url, request, clientId) {
  if (await isPrivateClient(clientId)) return fetch(request);
  const cache = await caches.open(CACHE_NAME);
  return (await cache.match(new Request(url, { credentials: 'omit' }))) || fetch(request);
}

async function navigationResponse(request, clientId) {
  if (await isPrivateClient(clientId)) return fetch(request);
  try {
    // Never store this response, even if it is successful.
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(CACHE_NAME);
    const shell = await cache.match(new Request(shellUrl, { credentials: 'omit' }));
    if (shell) return shell;
    throw error;
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('authorization') || request.headers.has('range')) return;
  if (request.referrer) {
    const referrer = new URL(request.referrer);
    if (referrer.origin === self.location.origin && (referrer.pathname === '/console' || referrer.pathname.startsWith('/console/'))) return;
  }
  if (url.pathname === '/console' || url.pathname.startsWith('/console/') || url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname === '/location/ws' || url.pathname.startsWith('/location/ws/')) return;
  if (request.mode === 'navigate') {
    const path = url.pathname === '/' ? '/' : url.pathname.replace(/\/$/, '');
    if (PUBLIC_ROUTES.has(path)) event.respondWith(navigationResponse(request, event.clientId));
    return;
  }
  if (!url.search && !url.hash && staticPaths.has(url.pathname)) event.respondWith(staticResponse(url.href, request, event.clientId));
});
