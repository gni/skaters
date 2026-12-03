import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '@/shared/i18n/locale';

export default function HorizontalScroll({ children, className = '' }: { children: ReactNode; className?: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const { text } = useLocale();

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const desktop = window.matchMedia('(min-width: 48rem)');
    const measure = () => {
      const left = desktop.matches && element.scrollLeft > 1;
      const right = desktop.matches && element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setEdges(previous => previous.left === left && previous.right === right ? previous : { left, right });
    };
    const wheel = (event: WheelEvent) => {
      if (!desktop.matches || event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      if (element.scrollWidth <= element.clientWidth + 1) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1);
      if ((delta < 0 && element.scrollLeft <= 1) || (delta > 0 && element.scrollLeft + element.clientWidth >= element.scrollWidth - 1)) return;
      event.preventDefault();
      element.scrollLeft += delta;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    const observeContent = () => { for (const child of element.children) observer.observe(child); measure(); };
    const mutations = new MutationObserver(observeContent);
    mutations.observe(element, { childList: true, subtree: true });
    observeContent();
    desktop.addEventListener('change', measure);
    element.addEventListener('scroll', measure, { passive: true });
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observer.disconnect();
      mutations.disconnect();
      desktop.removeEventListener('change', measure);
      element.removeEventListener('scroll', measure);
      element.removeEventListener('wheel', wheel);
    };
  }, []);

  function scroll(direction: number) {
    const element = viewport.current;
    if (!element) return;
    element.scrollBy({ left: direction * element.clientWidth * 0.8, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  return <div className={`ds-horizontal-scroll ${className}`}>
    {(edges.left || edges.right) && <div className="ds-horizontal-scroll-controls">
      <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" disabled={!edges.left} onClick={() => scroll(-1)} aria-label={text.scrollLeft}>‹</button>
      <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" disabled={!edges.right} onClick={() => scroll(1)} aria-label={text.scrollRight}>›</button>
    </div>}
    <div ref={viewport} className="ds-table-wrap ds-horizontal-scroll-viewport" tabIndex={edges.left || edges.right ? 0 : undefined}>{children}</div>
  </div>;
}
