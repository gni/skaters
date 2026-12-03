import { useLayoutEffect } from 'react';

export default function useMapPanelIsolation(enabled: boolean) {
  useLayoutEffect(() => {
    if (!enabled) return;
    const workspace = document.querySelector<HTMLElement>('.ds-map-workspace');
    if (!workspace) return;
    const stop = (event: Event) => event.stopPropagation();
    const panels = new Set<Element>();
    const events = ['wheel', 'dblclick', 'mousedown', 'touchstart'] as const;
    const sync = () => {
      const current = new Set(workspace.querySelectorAll('.ds-park-directory, .ds-map-inspector, .ds-map-overlay-start, .workspace-meetup-panel, .workspace-meetup-placement, .workspace-meetup-incoming'));
      for (const panel of panels) {
        if (current.has(panel)) continue;
        for (const type of events) panel.removeEventListener(type, stop);
        panels.delete(panel);
      }
      for (const panel of current) {
        if (panels.has(panel)) continue;
        for (const type of events) panel.addEventListener(type, stop, { passive: true });
        panels.add(panel);
      }
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(workspace, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      for (const panel of panels) for (const type of events) panel.removeEventListener(type, stop);
    };
  }, [enabled]);
}
