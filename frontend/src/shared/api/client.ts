import { localizeApiError, rateLimitMessage } from './errorMessages';
import { canRetryRead, readRetryAfter, waitForRetry } from './retryAfter';
import { config } from '@/shared/config';
import { platformApiRequest, platformLocks, isNativePlatformRuntime, publishAuthTransition, subscribeAuthTransitions, getConnectivityHint, type AuthTransition } from '@/shared/platform';
import type { User } from './contracts';
import { validateAuthenticatedUser } from './identityValidation';
import { InvalidResponseError, invalidResponse, readCursor, readRecord } from './responseValidation';

export const sessionExpiredEvent = 'skaters:session-expired';
export const remoteSessionChangedEvent = 'skaters:remote-session-changed';
export const sessionRecoveryStartedEvent = 'skaters:session-recovery-started';

export const API_URL = config.apiBase;

export class ApiError extends Error {
    constructor(public readonly status: number, message: string, public readonly detail: string = message, public readonly retryAfterMs: number | null = null) {
        super(message);
        this.name = 'ApiError';
    }
}

function getErrorMessage(payload: unknown): string {
    const fallback = 'An error occurred';
    if (typeof payload !== 'object' || payload === null || !('detail' in payload)) return fallback;

    const { detail } = payload;
    if (typeof detail === 'string') return detail || fallback;
    if (!Array.isArray(detail)) return fallback;

    const messages: string[] = [];
    for (const item of detail as readonly unknown[]) {
        if (typeof item === 'object' && item !== null && 'msg' in item && typeof item.msg === 'string' && item.msg) {
            messages.push(item.msg);
        }
    }
    return messages.join('; ') || fallback;
}

export const handleResponse = async (response: Response) => {
    if (!response.ok) {
        const payload: unknown = await response.json().catch(() => ({ detail: 'An unknown error occurred.' }));
        const detail = getErrorMessage(payload);
        const delay = readRetryAfter(response.headers.get('Retry-After'));
        const message = response.status === 503 && delay !== null ? rateLimitMessage(delay)
            : response.status === 429
            ? delay !== null ? rateLimitMessage(delay)
                : detail === 'An error occurred' || detail === 'An unknown error occurred.' ? rateLimitMessage(null) : localizeApiError(response.status, detail)
            : localizeApiError(response.status, detail);
        throw new ApiError(response.status, message, detail, delay);
    }
    if (response.status === 204 || response.headers.get("content-length") === "0") {
        return {};
    }
    return response.json().catch(error => {
        if (error instanceof SyntaxError) invalidResponse();
        throw error;
    });
};

let refreshInFlight: Promise<boolean> | undefined;
const sessionBindingHeader = 'X-Skater-Session';
let tabSession: string | undefined;

export async function prepareLocationSocketBinding(): Promise<string | undefined> {
    const binding = tabSession;
    if (!binding) return undefined;
    const generation = sessionGeneration;
    await prepareBoundSession(binding, generation);
    if (generation !== sessionGeneration || binding !== tabSession) {
        throw new Error('Reload your session before continuing.');
    }
    return binding;
}

export async function locationSocketProtocols(): Promise<string[] | undefined> {
    const binding = await prepareLocationSocketBinding();
    return binding ? ['skaters.location.v1', `skaters.session.${binding}`] : undefined;
}
let sessionGeneration = 0;
let sessionReads = new AbortController();
const readCooldowns = new Map<string, { until: number; status: number }>();
const MAX_READ_COOLDOWNS = 64;
const DEFAULT_READ_COOLDOWN_MS = 5000;

function rememberReadCooldown(key: string, response: Response): number | null {
    const delay = readRetryAfter(response.headers.get('Retry-After'));
    if (response.status !== 429 && !(response.status === 503 && delay !== null)) return null;
    const now = Date.now();
    const until = now + (delay ?? DEFAULT_READ_COOLDOWN_MS);
    for (const [entry, cooldown] of readCooldowns) {
        if (cooldown.until <= now) readCooldowns.delete(entry);
    }
    const previous = readCooldowns.get(key);
    readCooldowns.delete(key);
    readCooldowns.set(key, { until: Math.max(previous?.until ?? 0, until), status: response.status });
    while (readCooldowns.size > MAX_READ_COOLDOWNS) {
        const oldest = readCooldowns.keys().next();
        if (oldest.done) break;
        readCooldowns.delete(oldest.value);
    }
    return previous && previous.until > now ? null : delay;
}

export function getSessionGeneration(): number {
    return sessionGeneration;
}

export function captureSessionGeneration(): () => void {
    const generation = sessionGeneration;
    const binding = tabSession;
    return () => {
        if (generation !== sessionGeneration || binding !== tabSession) {
            throw new Error('Reload your session before continuing.');
        }
    };
}

function advanceSessionGeneration(): void {
    const previousReads = sessionReads;
    sessionGeneration += 1;
    sessionReads = new AbortController();
    readCooldowns.clear();
    refreshInFlight = undefined;
    previousReads.abort();
}

function expireSession(generation: number, binding: string | undefined): void {
    if (generation !== sessionGeneration || binding !== tabSession) return;
    tabSession = undefined;
    advanceSessionGeneration();
    // Other tabs must verify their own current cookie. Do not propagate an anonymous bootstrap failure.
    if (binding) publishAuthTransition('session-changed');
    window.dispatchEvent(new Event(sessionExpiredEvent));
}

export function invalidateLocalSessionBinding(): void {
    tabSession = undefined;
    advanceSessionGeneration();
    window.dispatchEvent(new Event(remoteSessionChangedEvent));
}

export function isSessionBindingConflict(error: unknown): boolean {
    return error instanceof ApiError && error.status === 409 &&
        error.detail === 'Your session changed in another tab. Reload before continuing.';
}

export function subscribeToRemoteSessionChanges(listener: (type: AuthTransition, deletedAccountId?: number) => void): () => void {
    return subscribeAuthTransitions((type, deletedAccountId) => {
        // Deletion cleanup is account-scoped, unlike a cookie transition.
        if (type !== 'account-deleted') invalidateLocalSessionBinding();
        listener(type, deletedAccountId);
    });
}

function withSessionLock<T>(operation: () => Promise<T>): Promise<T> {
    return platformLocks.isAvailable() ? platformLocks.requestExclusive('skaters-session', operation) : operation();
}

function refreshSession(): Promise<boolean> {
    if (!refreshInFlight) {
        const binding = tabSession;
        const generation = sessionGeneration;
        const operation = withSessionLock(async () => {
            if (generation !== sessionGeneration || binding !== tabSession) return false;
            const response = await platformApiRequest(`${API_URL}/auth/refresh`, {
                method: 'POST', credentials: 'include', cache: 'no-store',
                headers: {
                    'Accept': 'application/json', 'X-Skater-Action': '1',
                    ...(binding ? { [sessionBindingHeader]: binding } : {}),
                },
                signal: AbortSignal.timeout(10000),
            });
            if (response.status === 401) {
                expireSession(generation, binding);
                return false;
            }
            await handleResponse(response);
            return generation === sessionGeneration && binding === tabSession;
        }).finally(() => {
            if (refreshInFlight === operation) refreshInFlight = undefined;
        });
        refreshInFlight = operation;
    }
    return refreshInFlight;
}

async function prepareBoundSession(binding: string, generation: number, signal?: AbortSignal | null): Promise<void> {
    function checkTab() {
        signal?.throwIfAborted();
        if (generation !== sessionGeneration || binding !== tabSession) {
            throw new Error('Reload your session before continuing.');
        }
    }

    const probe = () => platformApiRequest(`${API_URL}/users/session`, {
        credentials: 'include', cache: 'no-store',
        headers: { [sessionBindingHeader]: binding },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });
    checkTab();
    let response = await probe();
    checkTab();
    if (response.status === 401 && await refreshSession()) {
        checkTab();
        response = await probe();
    }
    checkTab();
    if (response.status !== 204) {
        if (!response.ok) await handleResponse(response);
        throw new Error('Unexpected session verification response.');
    }
    checkTab();
}

/** Run a trusted native recording command against the current authenticated session.
 * Native code independently resolves and checks immutable account ownership.
 * Never automatically replay a recording mutation after failure.
 */
export async function withNativeRecordingSession<T>(
    operation: (binding: string) => Promise<T>,
    mode: 'local' | 'verified',
    signal?: AbortSignal,
): Promise<T> {
    if (!isNativePlatformRuntime()) throw new Error('Native recording unavailable');
    const binding = tabSession;
    const generation = sessionGeneration;
    if (!binding) throw new Error('Reload your session before continuing.');
    const check = () => {
        signal?.throwIfAborted();
        if (generation !== sessionGeneration || binding !== tabSession) {
            throw new Error('Reload your session before continuing.');
        }
    };
    check();
    if (mode === 'verified') await prepareBoundSession(binding, generation, signal);
    check();
    const result = await operation(binding);
    check();
    return result;
}

const noRefreshPaths = new Set([
    '/auth/login', '/auth/register', '/auth/logout', '/auth/refresh',
    '/auth/password-reset/request', '/auth/password-reset/confirm', '/capabilities',
]);

export const apiFetch = async (url: string, options: RequestInit = {}) => {
    const method = (options.method ?? 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') {
        const sessionSignal = sessionReads.signal;
        options = { ...options, signal: options.signal ? AbortSignal.any([options.signal, sessionSignal]) : sessionSignal };
    }
    const defaultOptions: RequestInit = {
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        credentials: 'include',
    };
    const headers = new Headers(defaultOptions.headers);
    new Headers(options.headers).forEach((value, name) => headers.set(name, value));
    if (!['GET', 'HEAD', 'OPTIONS'].includes((options.method ?? 'GET').toUpperCase())) {
        headers.set('X-Skater-Action', '1');
    }
    const mergedOptions = { ...defaultOptions, ...options, headers };
    const path = url.slice(API_URL.length).split('?')[0];
    if (path === '/auth/login' || path === '/auth/register') {
        return withSessionLock(async () => {
            const response = await platformApiRequest(url, mergedOptions);
            if (response.ok) {
                advanceSessionGeneration();
                tabSession = undefined;
                publishAuthTransition('session-changed');
            }
            return response;
        });
    }
    if (tabSession) headers.set(sessionBindingHeader, tabSession);
    const generation = sessionGeneration;
    const originalBinding = tabSession;
    const endsSession = method === 'POST' && ['/auth/logout', '/auth/logout-all', '/auth/change-password', '/users/me/delete'].includes(path);
    const publicWrite = path === '/auth/password-reset/request' || path === '/auth/password-reset/confirm';
    if (path !== '/auth/logout' && !publicWrite && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        const binding = tabSession;
        if (!binding) throw new Error('Reload your session before continuing.');
        await prepareBoundSession(binding, generation, options.signal);
        if (generation !== sessionGeneration || binding !== tabSession) {
            throw new Error('Reload your session before continuing.');
        }
    }
    if (endsSession) {
        return withSessionLock(async () => {
            options.signal?.throwIfAborted();
            if (generation !== sessionGeneration || originalBinding !== tabSession) {
                throw new Error('Reload your session before continuing.');
            }
            const response = await platformApiRequest(url, mergedOptions);
            if (response.ok) {
                if (generation === sessionGeneration && originalBinding === tabSession) {
                    tabSession = undefined;
                    advanceSessionGeneration();
                }
                // Account deletion publishes its scoped cleanup event from AuthContext.
                if (path !== '/users/me/delete') publishAuthTransition('signed-out');
            }
            return response;
        });
    }
    const safeRead = (method === 'GET' || method === 'HEAD') && options.body == null;
    const cooldownKey = `${method}:${path}`;
    const checkRead = () => {
        options.signal?.throwIfAborted();
        if (generation !== sessionGeneration || originalBinding !== tabSession) {
            throw new Error('Reload your session before continuing.');
        }
        const cooldown = readCooldowns.get(cooldownKey);
        if (!cooldown) return;
        const remaining = cooldown.until - Date.now();
        if (remaining > 0) throw new ApiError(cooldown.status, rateLimitMessage(remaining), undefined, remaining);
        readCooldowns.delete(cooldownKey);
    };
    const readRequest = async (allowRetry: boolean): Promise<Response> => {
        if (safeRead) checkRead();
        let response = await platformApiRequest(url, mergedOptions);
        if (!safeRead || options.signal?.aborted || generation !== sessionGeneration || originalBinding !== tabSession) return response;
        const delay = rememberReadCooldown(cooldownKey, response);
        if (allowRetry && canRetryRead(delay) && getConnectivityHint() !== 'offline') {
            void response.body?.cancel().catch(() => undefined);
            await waitForRetry(delay, options.signal);
            checkRead();
            response = await platformApiRequest(url, mergedOptions);
            if (!options.signal?.aborted && generation === sessionGeneration && originalBinding === tabSession) {
                rememberReadCooldown(cooldownKey, response);
            }
        }
        return response;
    };
    const response = await readRequest(true);
    if (response.status !== 401 || (method !== 'GET' && method !== 'HEAD') ||
        noRefreshPaths.has(path) || options.signal?.aborted || options.body != null) return response;
    if (!await refreshSession() || options.signal?.aborted || generation !== sessionGeneration) return response;
    const retried = await readRequest(false);
    if (retried.status === 401 && originalBinding) expireSession(generation, originalBinding);
    return retried;
};

export function rateLimitedErrorMessage(error: unknown, fallback: string): string {
    return error instanceof ApiError && (error.status === 429 || (error.status === 503 && error.retryAfterMs !== null))
        ? error.message : fallback;
}

export async function logoutUser(allDevices = false): Promise<void> {
    const response = await apiFetch(`${API_URL}/auth/${allDevices ? 'logout-all' : 'logout'}`, { method: 'POST' });
    await handleResponse(response);
}

export const getMyProfile = async (): Promise<User> => {
    const generation = sessionGeneration;
    const response = await apiFetch(`${API_URL}/users/me`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    try {
        const payload: unknown = await handleResponse(response);
        if (generation !== sessionGeneration) throw new Error('Your session changed. Reload before continuing.');
        const binding = response.headers.get(sessionBindingHeader);
        if (!binding || !/^[a-f0-9]{64}$/.test(binding) || (tabSession && tabSession !== binding)) invalidResponse();
        const profile = validateAuthenticatedUser(payload);
        tabSession = binding;
        return profile;
    } catch (error) {
        if (error instanceof InvalidResponseError && generation === sessionGeneration) invalidateLocalSessionBinding();
        throw error;
    }
};

export async function writeShare<T>(url: string, method: 'POST' | 'PUT', body?: string): Promise<T> {
    const binding = tabSession;
    const generation = sessionGeneration;
    if (!binding) throw new Error('Reload your session before continuing.');
    const { revision } = readRecord(await apiFetch(`${url}/revision`, { cache: 'no-store' }).then(handleResponse));
    if (typeof revision !== 'string' || !/^[0-9a-f]{32}$/.test(revision)) invalidResponse();
    if (generation !== sessionGeneration || binding !== tabSession) throw new Error('Reload your session before continuing.');
    return apiFetch(url, { method, body, headers: { 'X-Skater-Share-Revision': revision } }).then(handleResponse);
}

export const getCapabilities = (signal?: AbortSignal): Promise<unknown> =>
    apiFetch(`${API_URL}/capabilities`, { signal, cache: 'no-store' }).then(handleResponse);

export function readNextCursor(response: Response, header: 'X-Skaters-Next-After' | 'X-Skaters-Next-Before', previous?: string): string | null {
    return readCursor(response.headers.get(header), previous);
}
