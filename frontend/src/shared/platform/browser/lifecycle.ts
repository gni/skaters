import type { PlatformLifecycle } from '../contracts';

export function installBrowserPageRestoreProtection(): () => void {
  const onPageHide = (event: PageTransitionEvent) => {
    if (event.persisted) {
      document.getElementById('root')?.style.setProperty('display', 'none');
    }
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) window.location.reload();
  };
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
  };
}

export const browserLifecycle: PlatformLifecycle = {
  isHidden() {
    return document.hidden;
  },

  onVisibilityChange(listener) {
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },

  onPageHide(listener) {
    window.addEventListener('pagehide', listener);
    return () => window.removeEventListener('pagehide', listener);
  },
};
