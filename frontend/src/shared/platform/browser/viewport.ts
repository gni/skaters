export const WIDE_LAYOUT_QUERY = '(min-width: 64rem)';

export function isWideLayout(): boolean {
  return window.matchMedia(WIDE_LAYOUT_QUERY).matches;
}

export function subscribeToWideLayout(listener: () => void): () => void {
  const media = window.matchMedia(WIDE_LAYOUT_QUERY);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

/** Measure keyboard occlusion without changing the layout viewport or native insets. */
export function observeKeyboardViewport(): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};

  const root = document.documentElement;
  let frame = 0;
  let lastTop = 0;
  let lastBottom = 0;

  function update() {
    frame = 0;
    const active = document.activeElement;
    const editing = active instanceof HTMLElement && (
      active.isContentEditable ||
      (active instanceof HTMLTextAreaElement && !active.readOnly && !active.disabled) ||
      (active instanceof HTMLInputElement && !active.readOnly && !active.disabled && /^(text|search|email|password|url|tel|number)$/.test(active.type))
    );
    const unzoomed = Math.abs(viewport!.scale - 1) < 0.02;
    const top = editing && unzoomed ? Math.max(0, Math.round(viewport!.offsetTop)) : 0;
    const bottom = editing && unzoomed ? Math.max(0, Math.round(root.clientHeight - viewport!.height - viewport!.offsetTop)) : 0;

    if (top !== lastTop) {
      lastTop = top;
      root.style.setProperty('--ds-visual-keyboard-top', `${top}px`);
    }
    if (bottom !== lastBottom) {
      lastBottom = bottom;
      root.style.setProperty('--ds-visual-keyboard-bottom', `${bottom}px`);
    }
  }

  function schedule() {
    if (!frame) frame = window.requestAnimationFrame(update);
  }

  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  window.addEventListener('pageshow', schedule);
  document.addEventListener('focusin', schedule);
  document.addEventListener('focusout', schedule);
  schedule();

  return () => {
    if (frame) window.cancelAnimationFrame(frame);
    viewport.removeEventListener('resize', schedule);
    viewport.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
    window.removeEventListener('pageshow', schedule);
    document.removeEventListener('focusin', schedule);
    document.removeEventListener('focusout', schedule);
    root.style.removeProperty('--ds-visual-keyboard-top');
    root.style.removeProperty('--ds-visual-keyboard-bottom');
  };
}
