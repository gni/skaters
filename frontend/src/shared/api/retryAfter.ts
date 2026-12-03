const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MIN_COOLDOWN_MS = 1000;
const MAX_AUTOMATIC_RETRY_MS = 3000;

// Retry-After accepts nonnegative integer seconds or an HTTP date.
export function readRetryAfter(value: string | null, now = Date.now()): number | null {
  const header = value?.trim();
  if (!header || header.length > 128) return null;
  let delay: number;
  if (/^\d+$/.test(header)) {
    delay = Number(header) * 1000;
  } else {
    if (!/^(?:[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Za-z]+, \d{2}-[A-Za-z]{3}-\d{2} \d{2}:\d{2}:\d{2} GMT|[A-Za-z]{3} [A-Za-z]{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/.test(header)) return null;
    delay = Date.parse(header.endsWith('GMT') ? header : `${header} GMT`) - now;
  }
  if (Number.isNaN(delay)) return null;
  return Math.min(MAX_COOLDOWN_MS, Math.max(MIN_COOLDOWN_MS, delay));
}

export function retryAfterDelay(response: Response, fallback: number): number {
  return readRetryAfter(response.headers.get('Retry-After')) ?? fallback;
}

export function canRetryRead(delay: number | null): delay is number {
  return delay !== null && delay <= MAX_AUTOMATIC_RETRY_MS;
}

export function waitForRetry(delay: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const timer = setTimeout(() => { cleanup(); resolve(); }, delay);
    function abort() {
      clearTimeout(timer);
      cleanup();
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}
