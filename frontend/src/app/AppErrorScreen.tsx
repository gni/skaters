import { useEffect, useRef } from 'react';
import { ArrowPathIcon, ExclamationTriangleIcon, MapIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { isNativePlatformRuntime } from '@/shared/platform';
import { Link } from 'react-router-dom';
import { reportBrowserError } from '@/shared/platform/browser/errorReports';

export default function AppErrorScreen() {
  const { text } = useLocale();
  const native = isNativePlatformRuntime();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
    reportBrowserError('route_error');
  }, []);

  return (
    <main className="min-h-dvh grid place-items-center bg-canvas text-ink p-4">
      <section aria-labelledby="app-error-title" className="ds-error-panel w-full max-w-md space-y-4 rounded-xl border border-border bg-surface-overlay p-6">
        <ExclamationTriangleIcon className="size-6 text-danger" aria-hidden="true" />
        <h1 id="app-error-title" ref={heading} tabIndex={-1} className="ds-page-title">
          {text.appErrorTitle}
        </h1>
        <p className="ds-body-text max-w-prose text-ink-muted">{text.appErrorDescription}</p>
        <div className="flex max-w-md flex-col gap-3">
          {native ? <p className="ds-meta">{text.appErrorNativeRestart}</p> : <button type="button" className="ds-btn ds-btn-primary w-full" onClick={() => window.location.reload()}>
            <ArrowPathIcon className="size-4 shrink-0" aria-hidden="true" />
            {text.appErrorReload}
          </button>}
          {native ? <Link to="/" replace className="ds-btn ds-btn-secondary w-full">
            <MapIcon className="size-4 shrink-0" aria-hidden="true" />
            {text.appErrorReturnToMap}
          </Link> : <a href="/" className="ds-btn ds-btn-secondary w-full">
            <MapIcon className="size-4 shrink-0" aria-hidden="true" />
            {text.appErrorReturnToMap}
          </a>}
        </div>
      </section>
    </main>
  );
}
