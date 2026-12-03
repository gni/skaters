import type { PlatformLifecycle } from '../../../frontend/src/shared/platform/contracts';
import { browserLifecycle } from '../../../frontend/src/shared/platform/browser/lifecycle';

/** Desktop foreground policy: pause sensitive foreground activity when the window loses focus. */
export const desktopLifecycle: PlatformLifecycle = {
  isHidden() {
    return browserLifecycle.isHidden() || !document.hasFocus();
  },

  onVisibilityChange(listener) {
    let previous = desktopLifecycle.isHidden();
    const notify = () => {
      const hidden = desktopLifecycle.isHidden();
      if (hidden === previous) return;
      previous = hidden;
      listener();
    };
    const releaseVisibility = browserLifecycle.onVisibilityChange(notify);
    window.addEventListener('focus', notify);
    window.addEventListener('blur', notify);
    return () => {
      releaseVisibility();
      window.removeEventListener('focus', notify);
      window.removeEventListener('blur', notify);
    };
  },

  onPageHide(listener) {
    return browserLifecycle.onPageHide(listener);
  },
};
