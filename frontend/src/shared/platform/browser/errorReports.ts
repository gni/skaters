import { config } from '@/shared/config';
import { getConnectivityHint, isNativePlatformRuntime } from '@/shared/platform';
import { browserApiRequest } from './network';

type ErrorCategory = 'render_caught' | 'render_uncaught' | 'render_recoverable' | 'route_error' | 'chunk_failure';
const payloads: Readonly<Record<ErrorCategory, string>> = Object.freeze({
  render_caught: '{"event":"render_caught"}',
  render_uncaught: '{"event":"render_uncaught"}',
  render_recoverable: '{"event":"render_recoverable"}',
  route_error: '{"event":"route_error"}',
  chunk_failure: '{"event":"chunk_failure"}',
});
const lastSent = new Map<ErrorCategory, number>();
let remaining = 6;
let pending = false;

/** No raw error objects, route names, account data, persistence or delivery retries. */
export function reportBrowserError(category: ErrorCategory): void {
  if (!import.meta.env.PROD || isNativePlatformRuntime() || getConnectivityHint() === 'offline') return;
  if (!Object.hasOwn(payloads, category) || pending || remaining <= 0) return;
  const now = performance.now();
  if (now - (lastSent.get(category) ?? -Infinity) < 60_000) return;
  remaining -= 1;
  lastSent.set(category, now);
  pending = true;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  void browserApiRequest(`${config.apiBase}/security/client-error`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Skater-Action': '1' },
    body: payloads[category],
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
    signal: controller.signal,
  }).catch(() => undefined).finally(() => {
    window.clearTimeout(timer);
    pending = false;
  });
}
