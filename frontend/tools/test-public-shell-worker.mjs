import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';

const source = readFileSync(new URL('./public-shell-worker.js', import.meta.url), 'utf8');
const origin = 'https://example.test';

function harness({ offline = false, clientPath = '/', artifact = 'public artifact', manifest, artifactHeaders = {} } = {}) {
  const listeners = new Map();
  const calls = [];
  const cached = new Response('public shell');
  const context = {
    URL, Request, Response, Headers, Uint8Array, crypto: webcrypto,
    SHELL_VERSION: 'a'.repeat(32),
    SHELL_MANIFEST: manifest ?? [{ path: '/index.html' }, { path: '/assets/index-abcdefgh.js' }],
    self: {
      location: { origin },
      addEventListener: (name, callback) => listeners.set(name, callback),
      clients: { get: async () => ({ url: origin + clientPath }) },
    },
    caches: {
      open: async () => ({
        match: async request => { calls.push(['match', request.url]); return cached; },
        put: async (request, response) => { calls.push(['put', request.url, request.credentials, await response.text(), Object.fromEntries(response.headers)]); },
      }),
      keys: async () => ['other-app', 'skaters-public-shell-v1-' + 'b'.repeat(32), 'skaters-public-shell-v1-' + 'a'.repeat(32)],
      delete: async name => { calls.push(['delete', name]); return true; },
    },
    fetch: async request => {
      calls.push(['fetch', request.url]);
      if (offline) throw new TypeError('offline');
      if (!manifest) return new Response('network');
      calls.push(['credentials', request.credentials, request.redirect]);
      const response = new Response(artifact, { headers: artifactHeaders });
      Object.defineProperties(response, { url: { value: request.url }, type: { value: 'basic' } });
      return response;
    },
  };
  vm.runInNewContext(source, context);
  function dispatch(path, options = {}) {
    const request = { url: new URL(path, origin).href, method: 'GET', headers: new Headers(), mode: 'cors', referrer: '', ...options };
    let response;
    listeners.get('fetch')({ request, clientId: 'client', respondWith: value => { response = value; } });
    return response;
  }
  return { listeners, calls, dispatch };
}

test('private, unknown, third-party and mutation requests bypass the public shell', () => {
  const { dispatch, calls } = harness();
  for (const path of ['/api/users/me', '/location/ws', '/console/', '/console/assets/index-abcdefgh.js', '/unknown', 'https://other.example/assets/index-abcdefgh.js']) assert.equal(dispatch(path), undefined);
  assert.equal(dispatch('/index.html', { method: 'POST' }), undefined);
  assert.equal(dispatch('/index.html', { headers: new Headers({ Authorization: 'synthetic' }) }), undefined);
  assert.equal(dispatch('/assets/index-abcdefgh.js?private=1'), undefined);
  assert.equal(dispatch('/index.html', { referrer: origin + '/console/' }), undefined);
  assert.deepEqual(calls, []);
});

test('console clients never receive cached static shell resources', async () => {
  const { dispatch, calls } = harness({ clientPath: '/console/' });
  assert.equal(await (await dispatch('/assets/index-abcdefgh.js')).text(), 'network');
  assert.deepEqual(calls, [['fetch', origin + '/assets/index-abcdefgh.js']]);
});

test('offline navigation can return the verified public shell, but not private data', async () => {
  const { dispatch, calls } = harness({ offline: true });
  assert.equal(await (await dispatch('/?park=1', { mode: 'navigate' })).text(), 'public shell');
  assert.equal(dispatch('/api/users/me', { mode: 'navigate' }), undefined);
  assert.deepEqual(calls, [['fetch', origin + '/?park=1'], ['match', origin + '/index.html']]);
});

function install(harnessResult) {
  let installation;
  harnessResult.listeners.get('install')({ waitUntil: promise => { installation = promise; } });
  return installation;
}

const verifiedManifest = [{ path: '/index.html', bytes: Buffer.byteLength('public artifact'), sha256: createHash('sha256').update('public artifact').digest('hex') }];

test('installation fetches public artifacts without credentials and retains only approved headers', async () => {
  const result = harness({ manifest: verifiedManifest, artifactHeaders: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'", 'X-Private-Metadata': 'synthetic', 'Cache-Control': 'no-store' } });
  await install(result);
  assert.deepEqual(result.calls.find(call => call[0] === 'credentials'), ['credentials', 'omit', 'error']);
  const stored = result.calls.find(call => call[0] === 'put');
  assert.equal(stored[2], 'omit');
  assert.equal(stored[3], 'public artifact');
  assert.equal(stored[4]['content-security-policy'], "default-src 'self'");
  assert.equal(stored[4]['x-private-metadata'], undefined);
});

test('installation rejects oversized, altered and explicitly private artifacts', async () => {
  for (const options of [
    { artifact: 'public artifact with extra bytes' },
    { artifact: 'PUBLIC ARTIFACT' },
    { artifactHeaders: { Vary: 'Accept-Encoding, Cookie' } },
    { artifactHeaders: { 'Cache-Control': 'private, max-age=60' } },
  ]) {
    const result = harness({ manifest: verifiedManifest, ...options });
    await assert.rejects(install(result));
    assert.equal(result.calls.some(call => call[0] === 'put'), false);
    assert.deepEqual(result.calls.at(-1), ['delete', 'skaters-public-shell-v1-' + 'a'.repeat(32)]);
  }
});

test('activation removes only older owned cache names and never claims clients', async () => {
  const { listeners, calls } = harness();
  let activation;
  listeners.get('activate')({ waitUntil: promise => { activation = promise; } });
  await activation;
  assert.deepEqual(calls, [['delete', 'skaters-public-shell-v1-' + 'b'.repeat(32)]]);
});
