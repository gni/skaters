import { createMemoryRouter } from 'react-router-dom';
import { installNativePlatformRuntime, type NativePlatformRuntime } from '@/shared/platform';
import { createNativeBackHandler } from '@/shared/platform/native/navigation';
import { parseNativePublicLink, notifyPublicLinkNavigationDeferred, dismissPublicLinkNavigationDeferred } from '@/shared/platform/native/deepLinks';
import { isChunkReloadBlocked } from '@/shared/platform/chunkRecovery';

export interface NativeApplicationEvents {
  dismissKeyboard(): Promise<boolean> | boolean;
  subscribeBack?(listener: () => void): Promise<() => Promise<void>>;
  getLaunchUrl?(): Promise<string | null>;
  subscribeUrlOpen?(listener: (url: string) => void): Promise<() => Promise<void>>;
}

export interface NativeApplicationHandle {
  dispose(): Promise<void>;
}

/** Required native services must be initialized successfully before calling this function. */
export async function startNativeApplication(
  container: HTMLElement,
  runtime: NativePlatformRuntime,
  events: NativeApplicationEvents,
): Promise<NativeApplicationHandle> {
  if (runtime.platform === 'android' && !events.subscribeBack) {
    throw new Error('Android navigation integration is unavailable');
  }
  installNativePlatformRuntime(runtime);

  // Load application services only after installing the native runtime.
  const { createApplicationRoutes, mountApplication } = await import('./bootstrap');
  const publicOrigin = import.meta.env.VITE_PUBLIC_APP_ORIGIN;
  let releaseLinks: (() => Promise<void>) | undefined;
  let receiveLink = (_url: string) => {};
  let earlyLink: string | null = null;
  receiveLink = url => {
    const link = parseNativePublicLink(url, publicOrigin);
    if (link) earlyLink = link.destination;
  };
  if (events.subscribeUrlOpen) {
    try {
      releaseLinks = await events.subscribeUrlOpen(url => receiveLink(url));
    } catch {
      // Optional public link handling must not prevent ordinary startup.
    }
  }
  let launchDestination = '/';
  try {
    const launchUrl = await events.getLaunchUrl?.();
    launchDestination = earlyLink ?? parseNativePublicLink(launchUrl, publicOrigin)?.destination ?? '/';
  } catch {
    launchDestination = earlyLink ?? '/';
  }
  let router: ReturnType<typeof createMemoryRouter>;
  try {
    router = createMemoryRouter(createApplicationRoutes(), { initialEntries: [launchDestination] });
  } catch (error) {
    if (releaseLinks) await releaseLinks().catch(() => undefined);
    throw error;
  }
  let entries = [router.state.location.key];
  let index = 0;
  let disposed = false;
  let ready = false;
  let releaseBack: (() => Promise<void>) | undefined;
  let unmount: (() => void) | undefined;
  let linkNavigationPending = false;
  let lastLink = launchDestination;
  let lastLinkAt = Date.now();
  receiveLink = url => {
    if (disposed || !ready) return;
    const link = parseNativePublicLink(url, publicOrigin);
    if (!link) return;
    const destination = link.destination;
    const now = Date.now();
    if (destination === lastLink && now - lastLinkAt < 2000) return;
    if (destination === router.state.location.pathname + router.state.location.search) return;
    // Fail closed rather than replacing an unsaved draft or scheduling a link
    // to execute later under a potentially different account.
    if (linkNavigationPending || isChunkReloadBlocked() || router.state.navigation.state !== 'idle' ||
        [...router.state.blockers.values()].some(blocker => blocker.state !== 'unblocked')) {
      notifyPublicLinkNavigationDeferred();
      return;
    }
    dismissPublicLinkNavigationDeferred();
    lastLink = destination;
    lastLinkAt = now;
    linkNavigationPending = true;
    void router.navigate(destination).catch(() => undefined).finally(() => { linkNavigationPending = false; });
  };

  const unsubscribe = router.subscribe(state => {
    const key = state.location.key;
    if (entries[index] === key) return;
    if (state.historyAction === 'PUSH') {
      entries = [...entries.slice(0, index + 1), key];
      index = entries.length - 1;
    } else if (state.historyAction === 'REPLACE') {
      entries[index] = key;
    } else {
      const previousIndex = entries.indexOf(key);
      if (previousIndex >= 0) index = previousIndex;
      else {
        entries = [key];
        index = 0;
      }
    }
  });

  const onBack = createNativeBackHandler({
    dismissKeyboard: () => events.dismissKeyboard(),
    canNavigateBack: () => index > 0 && !['/', '/login'].includes(router.state.location.pathname),
    navigateBack: () => router.navigate(-1),
    currentPath: () => router.state.location.pathname,
    navigateToMap: () => router.navigate('/', { replace: true }),
  });

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    ready = false;
    try {
      try { if (releaseBack) await releaseBack(); }
      finally { if (releaseLinks) await releaseLinks(); }
    } finally {
      unsubscribe();
      try { unmount?.(); } finally { router.dispose(); }
    }
  }

  try {
    if (events.subscribeBack) {
      releaseBack = await events.subscribeBack(() => {
        if (!ready || disposed || router.state.navigation.state !== 'idle' ||
            [...router.state.blockers.values()].some(blocker => blocker.state !== 'unblocked')) return;
        void onBack().catch(() => {
          // Do not bypass navigation protections if native handling fails.
          console.warn('Native navigation action could not be completed');
        });
      });
    }
    unmount = mountApplication(container, router);
    ready = true;
    return { dispose };
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}
