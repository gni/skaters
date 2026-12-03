import { Component, type ReactNode } from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';

type BoundaryProps = {
  children: ReactNode;
  fallback: (retry: () => void) => ReactNode;
};

class ContentBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  private retry = () => {
    this.setState({ failed: false });
  };

  render() {
    return this.state.failed ? this.props.fallback(this.retry) : this.props.children;
  }
}

type Props = {
  children: ReactNode;
  resetKey?: string | number;
  label?: string;
  retryNote?: string;
};

/** Retry only the failed subtree. Do not retry requests or reload the application. */
export function FeatureErrorBoundary({ children, resetKey, label, retryNote }: Props) {
  const { text } = useLocale();
  return <ContentBoundary key={resetKey} fallback={retry => (
    <div className="min-w-0 space-y-2 py-2">
      <div role="alert" className="space-y-1 text-sm text-ink-muted">
        {label && <p className="font-medium text-ink wrap-break-word">{label}</p>}
        <p>{text.featureDisplayFailed}</p>
        {retryNote && <p className="ds-meta">{retryNote}</p>}
      </div>
      <button type="button" className="ds-btn ds-btn-secondary" onClick={retry} aria-label={label ? text.featureRetryNamed.replace('{feature}', () => label) : undefined}>
        <ArrowPathIcon className="size-4 shrink-0" aria-hidden="true" />{text.retry}
      </button>
    </div>
  )}>{children}</ContentBoundary>;
}
