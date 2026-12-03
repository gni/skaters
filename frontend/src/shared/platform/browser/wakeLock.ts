/** Best-effort screen wake lock for a foreground browser recording. */
export function keepRecordingScreenAwake(
    wakeLock: WakeLock | undefined = navigator.wakeLock,
    visibility: Document = document,
    lifecycle: Window = window,
): () => void {
    if (!wakeLock || typeof wakeLock.request !== 'function') return () => undefined;

    let stopped = false;
    let pageHidden = false;
    let generation = 0;
    let pending = false;
    let sentinel: WakeLockSentinel | null = null;

    const canAcquire = () => !stopped && !pageHidden && visibility.visibilityState === 'visible';

    function release(lock: WakeLockSentinel) {
        // Browsers may already have released a lock on a visibility change.
        try {
            if (!lock.released) void lock.release().catch(() => undefined);
        } catch { /* Wake lock is optional. */ }
    }

    function invalidate() {
        generation += 1;
        const previous = sentinel;
        sentinel = null;
        if (previous) release(previous);
    }

    async function acquire() {
        if (!canAcquire() || pending || (sentinel && !sentinel.released)) return;
        const requestedGeneration = generation;
        pending = true;
        try {
            const lock = await wakeLock!.request('screen');
            if (!canAcquire() || requestedGeneration !== generation) {
                release(lock);
                return;
            }
            if (lock.released) return;
            sentinel = lock;
            lock.addEventListener('release', () => {
                if (sentinel === lock) sentinel = null;
                // No retry loop when the OS revokes a lock because of power
                // constraints. The next foreground transition can try again.
            }, { once: true });
        } catch { /* Unsupported, denied or power constrained: keep recording. */ }
        finally {
            pending = false;
            // A hide/show transition may have happened while request() was
            // pending. Try only for that newer visible generation.
            if (requestedGeneration !== generation && canAcquire()) void acquire();
        }
    }

    function onVisibilityChange() {
        if (visibility.visibilityState !== 'visible') invalidate();
        else void acquire();
    }

    function onPageHide() {
        pageHidden = true;
        invalidate();
    }

    function onPageShow() {
        pageHidden = false;
        void acquire();
    }

    visibility.addEventListener('visibilitychange', onVisibilityChange);
    lifecycle.addEventListener('pagehide', onPageHide);
    lifecycle.addEventListener('pageshow', onPageShow);
    void acquire();

    return () => {
        if (stopped) return;
        stopped = true;
        visibility.removeEventListener('visibilitychange', onVisibilityChange);
        lifecycle.removeEventListener('pagehide', onPageHide);
        lifecycle.removeEventListener('pageshow', onPageShow);
        invalidate();
    };
}
