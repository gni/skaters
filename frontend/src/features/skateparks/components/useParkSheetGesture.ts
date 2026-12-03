import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { PointerEvent, RefObject } from 'react';

export type ParkSheetPosition = 'peek' | 'half' | 'full';

type Drag = {
  startY: number;
  startOffset: number;
  offset: number;
  lastY: number;
  lastTime: number;
  velocity: number;
  moved: boolean;
  snaps: Record<ParkSheetPosition, number>;
};

export function useParkSheetGesture(enabled: boolean, position: ParkSheetPosition, onSnap: (position: ParkSheetPosition) => void, scrollerRef: RefObject<HTMLDivElement | null>, summaryHost?: HTMLElement | null) {
  const railRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const pointer = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const snapCallback = useRef(onSnap);

  useLayoutEffect(() => { snapCallback.current = onSnap; }, [onSnap]);

  useLayoutEffect(() => {
    const rail = railRef.current;
    const workspace = rail?.parentElement;
    const header = rail?.querySelector<HTMLElement>('.ds-park-sheet-header');
    if (!enabled || !rail || !workspace || !header) return;
    const measure = () => {
      const headerHeight = Math.ceil(header.getBoundingClientRect().height + rail.offsetHeight - rail.clientHeight);
      workspace.style.setProperty('--park-sheet-header', `${headerHeight}px`);
      workspace.style.setProperty('--park-sheet-peek', `${headerHeight}px`);

    };
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    measure();
    return () => {
      observer.disconnect();
      workspace.style.removeProperty('--park-sheet-header');
      workspace.style.removeProperty('--park-sheet-peek');
    };
  }, [enabled, summaryHost]);

  const reset = useCallback(() => {
    drag.current = null;
    pointer.current = null;
    railRef.current?.style.removeProperty('--park-sheet-drag-offset');
    railRef.current?.removeAttribute('data-dragging');
  }, []);

  const begin = useCallback((y: number, time: number) => {
    const rail = railRef.current;
    const workspace = rail?.parentElement;
    const header = rail?.querySelector<HTMLElement>('.ds-park-sheet-header');
    if (!enabled || !rail || !workspace || !header || drag.current) return false;
    const height = rail.offsetHeight;
    if (!height) return false;
    const measuredPeek = Number.parseFloat(workspace.style.getPropertyValue('--park-sheet-peek'));
    const peek = Math.max(0, height - (Number.isFinite(measuredPeek) ? measuredPeek : header.offsetHeight));
    const half = Math.min(peek, height / 3);
    const offset = Math.max(0, Math.min(peek, rail.getBoundingClientRect().top - workspace.getBoundingClientRect().bottom + height));
    drag.current = { startY: y, startOffset: offset, offset, lastY: y, lastTime: time, velocity: 0, moved: false, snaps: { peek, half, full: 0 } };
    rail.setAttribute('data-dragging', 'true');
    rail.style.setProperty('--park-sheet-drag-offset', `${offset}px`);
    return true;
  }, [enabled]);

  const move = useCallback((y: number, time: number) => {
    const current = drag.current;
    if (!current) return;
    const delta = y - current.startY;
    if (Math.abs(delta) > 6) current.moved = true;
    const elapsed = time - current.lastTime;
    if (elapsed > 0) {
      const sample = (y - current.lastY) / elapsed;
      current.velocity = elapsed > 100 ? sample : current.velocity * 0.35 + sample * 0.65;
      current.lastY = y;
      current.lastTime = time;
    }
    current.offset = Math.max(0, Math.min(current.snaps.peek, current.startOffset + delta));
    railRef.current?.style.setProperty('--park-sheet-drag-offset', `${current.offset}px`);
  }, []);

  const finish = useCallback((time: number, cancelled = false) => {
    const current = drag.current;
    if (!current) return;
    let target: ParkSheetPosition = position;
    if (!cancelled && current.moved) {
      const velocity = time - current.lastTime > 100 ? 0 : current.velocity;
      const distance = current.lastY - current.startY;
      if (Math.abs(velocity) >= 0.65 && Math.abs(distance) >= 16) {
        target = velocity > 0 ? 'peek' : 'full';
      } else {
        const projected = current.offset + velocity * 100;
        const candidates: readonly ParkSheetPosition[] = ['peek', 'half', 'full'];
        target = candidates.reduce((nearest, candidate) => Math.abs(current.snaps[candidate] - projected) < Math.abs(current.snaps[nearest] - projected) ? candidate : nearest, position);
      }
    }
    reset();
    if (!cancelled && current.moved) {
      suppressClick.current = true;
      snapCallback.current(target);
    }
  }, [position, reset]);

  useLayoutEffect(() => {
    if (!enabled || !summaryHost) return;
    if (position === 'peek' && scrollerRef.current) scrollerRef.current.scrollTop = 0;

  }, [enabled, position, summaryHost, scrollerRef]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!enabled || summaryHost || position === 'peek' || !scroller) return;
    let touch: { id: number; x: number; y: number; time: number; dragging: boolean } | null = null;
    const start = (event: TouchEvent) => {
      if (event.touches.length !== 1) { touch = null; reset(); return; }
      const point = event.touches[0];
      touch = { id: point.identifier, x: point.clientX, y: point.clientY, time: event.timeStamp, dragging: false };
    };
    const update = (event: TouchEvent) => {
      if (!touch) return;
      if (event.touches.length !== 1) {
        if (touch.dragging) reset();
        touch = null;
        return;
      }
      const point = Array.from(event.touches).find(item => item.identifier === touch?.id);
      if (!point) return;
      if (!event.cancelable) {
        if (touch.dragging) reset();
        touch = null;
        return;
      }
      if (!touch.dragging) {
        const dy = point.clientY - touch.y;
        const dx = point.clientX - touch.x;
        if (scroller.scrollTop > 1 || dy < 0) {
          touch.x = point.clientX;
          touch.y = point.clientY;
          touch.time = event.timeStamp;
          return;
        }
        if (dy < 8 || Math.abs(dx) > dy) return;
        if (!begin(touch.y, touch.time)) return;
        touch.dragging = true;
      }
      event.preventDefault();
      move(point.clientY, event.timeStamp);
    };
    const end = (event: TouchEvent) => {
      if (!touch) return;
      const point = Array.from(event.changedTouches).find(item => item.identifier === touch?.id);
      if (!point) return;
      if (touch.dragging) {
        const cancelled = event.type === 'touchcancel';
        if (!cancelled && drag.current && point.clientY !== drag.current.lastY) move(point.clientY, event.timeStamp);
        finish(event.timeStamp, cancelled);
      }
      touch = null;
    };
    scroller.addEventListener('touchstart', start, { passive: true });
    scroller.addEventListener('touchmove', update, { passive: false });
    scroller.addEventListener('touchend', end);
    scroller.addEventListener('touchcancel', end);
    return () => {
      scroller.removeEventListener('touchstart', start);
      scroller.removeEventListener('touchmove', update);
      scroller.removeEventListener('touchend', end);
      scroller.removeEventListener('touchcancel', end);
      reset();
    };
  }, [enabled, position, scrollerRef, summaryHost, begin, move, finish, reset]);

  useLayoutEffect(() => {
    reset();
    return reset;
  }, [enabled, position, summaryHost, reset]);

  return {
    railRef,
    suppressClick,
    handleProps: {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (!event.isPrimary || event.button !== 0) return;
        suppressClick.current = false;
        if (!begin(event.clientY, event.timeStamp)) return;
        pointer.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        if (pointer.current === event.pointerId) move(event.clientY, event.timeStamp);
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        if (pointer.current !== event.pointerId) return;
        if (drag.current && event.clientY !== drag.current.lastY) move(event.clientY, event.timeStamp);
        finish(event.timeStamp);
      },
      onPointerCancel(event: PointerEvent<HTMLButtonElement>) {
        if (pointer.current === event.pointerId) reset();
      },
      onLostPointerCapture(event: PointerEvent<HTMLButtonElement>) {
        if (pointer.current === event.pointerId) reset();
      },
    },
  };
}
