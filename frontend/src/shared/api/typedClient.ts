import createClient from 'openapi-fetch';
import type { paths } from './generated';
import { API_URL, apiFetch, handleResponse, captureSessionGeneration } from './client';
import { invalidResponse } from './responseValidation';

// This origin is only a namespace for constructing generated requests.
// Actual networking always goes through apiFetch and the platform transport.
const requestOrigin = 'https://skaters.invalid';

// All generated requests use the existing session, CSRF and refresh transport.
export const typedClient = createClient<paths>({
  baseUrl: new URL(API_URL, requestOrigin).href,
  fetch: async (request) => {
    const url = new URL(request.url);
    if (url.origin !== requestOrigin || url.hash || !url.pathname.startsWith(`${API_URL}/`)) {
      throw new Error('Invalid API destination');
    }
    const checkSession = captureSessionGeneration();
    const method = request.method.toUpperCase();
    if (request.body !== null && !request.headers.get('content-type')?.startsWith('application/json')) {
      throw new Error('Generated API transport supports JSON request bodies only');
    }
    const body = request.body === null ? undefined : await request.text();
    request.signal.throwIfAborted();
    checkSession();
    const response = await apiFetch(`${url.pathname}${url.search}`, {
      method,
      body,
      headers: request.headers,
      signal: request.signal,
      cache: request.cache,
    });
    if (!response.ok) await handleResponse(response);
    if (method === 'GET' || method === 'HEAD') {
      request.signal.throwIfAborted();
      checkSession();
    }
    return response;
  },
});

export function requireData<T>(data: T | undefined): T {
  if (data == null) invalidResponse();
  return data;
}
