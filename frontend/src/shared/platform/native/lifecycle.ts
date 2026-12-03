import type { PlatformLifecycle } from '../contracts';
import { browserLifecycle } from '../browser/lifecycle';

export interface NativeActivityBridge {
  getAppActive(): Promise<boolean>;
  subscribeAppActivity(listener: (active: boolean) => void): Promise<() => Promise<void>>;
  subscribeAppBackground(listener: () => void): Promise<() => Promise<void>>;
}

export interface NativeLifecycleHandle {
  readonly lifecycle: PlatformLifecycle;
  dispose(): Promise<void>;
}

export async function createNativeLifecycle(bridge: NativeActivityBridge): Promise<NativeLifecycleHandle> {
  const visibilityListeners = new Set<() => void>();
  const hideListeners = new Set<() => void>();
  let active = false;
  let disposed = false;
  let revision = 0;
  let previousHidden = true;

  const isHidden = () => !active || browserLifecycle.isHidden();
  const notify = () => {
    if (disposed) return;
    const hidden = isHidden();
    if (hidden === previousHidden) return;
    previousHidden = hidden;
    for (const listener of [...visibilityListeners]) listener();
  };

  const releaseNative = await bridge.subscribeAppActivity(value => {
    if (disposed) return;
    revision++;
    active = value;
    notify();
  });

  let releaseBackground: (() => Promise<void>) | undefined;
  try {
    releaseBackground = await bridge.subscribeAppBackground(() => {
      if (!disposed) for (const listener of [...hideListeners]) listener();
    });
    const initialRevision = revision;
    const initialState = await bridge.getAppActive();
    if (revision === initialRevision) active = initialState;
  } catch (error) {
    disposed = true;
    await Promise.allSettled([releaseNative(), ...(releaseBackground ? [releaseBackground()] : [])]);
    throw error;
  }

  previousHidden = isHidden();
  const releaseVisibility = browserLifecycle.onVisibilityChange(notify);
  const releasePageHide = browserLifecycle.onPageHide(() => {
    if (!disposed) for (const listener of [...hideListeners]) listener();
  });

  const lifecycle: PlatformLifecycle = {
    isHidden,
    onVisibilityChange(listener) {
      if (disposed) return () => undefined;
      visibilityListeners.add(listener);
      return () => { visibilityListeners.delete(listener); };
    },
    onPageHide(listener) {
      if (disposed) return () => undefined;
      hideListeners.add(listener);
      return () => { hideListeners.delete(listener); };
    },
  };

  return {
    lifecycle,
    async dispose() {
      if (disposed) return;
      disposed = true;
      releaseVisibility();
      releasePageHide();
      visibilityListeners.clear();
      hideListeners.clear();
      const results = await Promise.allSettled([releaseNative(), ...(releaseBackground ? [releaseBackground()] : [])]);
      if (results.some(result => result.status === 'rejected')) throw new Error('Native lifecycle cleanup failed');
    },
  };
}
