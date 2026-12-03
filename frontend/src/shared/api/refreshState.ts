import { ApiError } from './client';

/** Only transport failures and temporary server unavailability permit stale reads. */
export function isTransientReadFailure(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 0 || error.status === 408 || error.status === 429 ||
      [500, 502, 503, 504].includes(error.status);
  }
  return error instanceof TypeError ||
    (error instanceof DOMException && ['NetworkError', 'TimeoutError'].includes(error.name));
}

/** The caller must independently verify the current account and session. */
export function readableQueryData<T>(data: T | undefined, error: unknown, authorized: boolean): T | undefined {
  if (!authorized || (error != null && !isTransientReadFailure(error))) return undefined;
  return data;
}
