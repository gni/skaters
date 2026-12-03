import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { FeatureErrorBoundary } from '@/shared/ui/FeatureErrorBoundary';
import { useLocale } from '@/shared/i18n/locale';
import { isMapDesktop, subscribeToMapDesktop } from '../mapViewport';

type Props = {
  title: string;
  panelId?: string;
  children: ReactNode | ((close: () => void) => ReactNode);
  className?: string;
  initiallyOpen?: boolean;
  mobilePanel?: boolean;
};

function SectionContent({ children, close }: { children: Props['children']; close: () => void }) {
  return typeof children === 'function' ? children(close) : children;
}

export default function ParkDetailSection({ title, panelId = title, children, className = '', initiallyOpen = false, mobilePanel = true }: Props) {
  const { text } = useLocale();
  const wide = useSyncExternalStore(subscribeToMapDesktop, isMapDesktop, () => false);
  const location = useLocation();
  const navigate = useNavigate();
  const navigating = useRef(false);
  const open = !wide && mobilePanel && location.state?.parkDetailPanel === panelId;
  useLayoutEffect(() => { navigating.current = false; }, [location.key]);

  function openPanel() {
    if (open || navigating.current || location.state?.parkDetailPanel) return;
    navigating.current = true;
    void navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, {
      state: { ...location.state, parkDetailPanel: panelId },
      preventScrollReset: true,
    });
  }

  function close() {
    if (!open || navigating.current) return;
    navigating.current = true;
    void navigate(-1);
  }
  const content = <FeatureErrorBoundary resetKey={panelId} label={title}>
    <SectionContent close={close}>{children}</SectionContent>
  </FeatureErrorBoundary>;

  if (wide || !mobilePanel) return <details className={`ds-park-disclosure ${className}`} open={initiallyOpen || undefined}>
    <summary className="ds-park-text-action cursor-pointer">{title}</summary>
    {content}
  </details>;

  return <div className={className}>
    <button type="button" className="ds-park-panel-trigger ds-park-text-action" aria-haspopup="dialog" aria-expanded={open} onClick={openPanel}>
      <span className="min-w-0 flex-1 text-start">{title}</span>
      <ChevronRightIcon className="size-4 shrink-0" aria-hidden="true" />
    </button>
    <PlatformDialog open={open} onClose={next => { if (!next) close(); }} className="relative z-50">
      <div className="workspace-scrim" aria-hidden="true" />
      <div className="ds-dialog-viewport flex overflow-hidden">
        <DialogPanel className="ds-park-section-panel flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
          <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
            <button type="button" data-autofocus aria-label={text.parkDetailBack} className="ds-btn ds-btn-icon ds-btn-ghost shrink-0" onClick={close}><ChevronLeftIcon className="size-4" aria-hidden="true" /></button>
            <DialogTitle className="min-w-0 flex-1 text-base font-semibold">{title}</DialogTitle>
          </header>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">{content}</div>
        </DialogPanel>
      </div>
    </PlatformDialog>
  </div>;
}
