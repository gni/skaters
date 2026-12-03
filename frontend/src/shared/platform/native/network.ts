import { config } from '@/shared/config';
import type { ApiTransport } from '../contracts';
import type { NativeApiBridge, NativeHttpMethod } from './contracts';

const methods: ReadonlySet<string> = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const requestHeaders = new Set(['accept', 'content-type', 'x-skater-action', 'x-skater-session', 'x-skater-share-revision']);
const responseHeaders = new Set(['content-type', 'x-skater-session', 'x-skaters-next-after', 'x-skaters-next-before', 'x-request-id', 'retry-after']);
const MAX_BODY_BYTES = 512 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const validationOrigin = 'https://skaters.invalid';

function validatePath(path: string): string {
  const prefix = `${config.apiBase}/`;
  if (!path.startsWith(prefix) || /[\\\u0000-\u0020\u007f]/.test(path)) {
    throw new Error('Invalid native API destination');
  }
  if (path.includes('#')) throw new Error('Invalid native API destination');
  const destination = new URL(path, validationOrigin);
  if (destination.origin !== validationOrigin || destination.hash ||
      !destination.pathname.startsWith(prefix) ||
      /%(?:2f|5c|2e|25)/i.test(destination.pathname) ||
      destination.pathname !== path.split('?')[0]) {
    throw new Error('Invalid native API destination');
  }
  return `${destination.pathname}${destination.search}`;
}

export function createNativeApiTransport(bridge: NativeApiBridge): ApiTransport {
  return async (path, options = {}) => {
    const signal = options.signal ?? undefined;
    signal?.throwIfAborted();
    const destination = validatePath(path);
    const method = (options.method ?? 'GET').toUpperCase();
    if (!methods.has(method)) throw new Error('Unsupported native API method');

    const headers: Record<string, string> = {};
    new Headers(options.headers).forEach((value, name) => {
      if (!requestHeaders.has(name)) throw new Error('Unsupported native API header');
      headers[name] = value;
    });

    const body = options.body ?? null;
    if (body !== null && typeof body !== 'string') {
      throw new Error('Native API transport supports JSON request bodies only');
    }
    if (body !== null && ((method === 'GET' || method === 'HEAD') ||
        headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json' ||
        new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES)) {
      throw new Error('Invalid native API request body');
    }

    const result = await bridge.send({ path: destination, method: method as NativeHttpMethod, headers, body }, signal);
    signal?.throwIfAborted();
    if (!result || typeof result !== 'object' ||
        !Number.isInteger(result.status) || result.status < 200 || result.status > 599 ||
        (result.status >= 300 && result.status < 400) ||
        !result.headers || typeof result.headers !== 'object' || Array.isArray(result.headers) ||
        (result.body !== null && typeof result.body !== 'string') ||
        (typeof result.body === 'string' && (result.body.length > MAX_RESPONSE_BYTES ||
          new TextEncoder().encode(result.body).byteLength > MAX_RESPONSE_BYTES))) {
      throw new Error('Invalid native API response');
    }

    const safeHeaders = new Headers();
    for (const [name, value] of Object.entries(result.headers)) {
      if (method === 'POST' && destination === `${config.apiBase}/users/me/delete` && result.status === 200 && name.toLowerCase() === 'x-skaters-local-cleanup-failed' && value === '1') {
        safeHeaders.set('x-skaters-local-cleanup-failed', '1');
      } else if (responseHeaders.has(name.toLowerCase()) && typeof value === 'string') {
        safeHeaders.set(name, value);
      }
    }
    safeHeaders.set('cache-control', 'no-store');
    const responseBody = method === 'HEAD' || result.status === 204 || result.status === 205 ? null : result.body;
    if (responseBody === null || responseBody === '') safeHeaders.set('content-length', '0');
    return new Response(responseBody, { status: result.status, headers: safeHeaders });
  };
}
