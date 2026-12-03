import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { rateLimitedErrorMessage } from '@/shared/api/client';

type Props = {
  refreshing: boolean;
  stale: boolean;
  error?: unknown;
  retryDisabled?: boolean;
  onRetry: () => void;
};

export function RefreshNotice({ refreshing, stale, error, retryDisabled = false, onRetry }: Props) {
  const { text } = useLocale();
  if (!refreshing && !stale) return null;
  const rateLimit = stale ? rateLimitedErrorMessage(error, '') : '';
  return <div className="flex flex-wrap items-center justify-between gap-2">
    <div className="min-w-0 flex-1 space-y-1">
      {stale && <p role="alert" className="ds-meta">{text.refreshShowingPrevious}{rateLimit ? ` ${rateLimit}` : ''}</p>}
      {refreshing && <p role="status" className="ds-meta">{text.refreshingContent}</p>}
    </div>
    {stale && <button type="button" className="ds-btn ds-btn-secondary shrink-0" disabled={refreshing || retryDisabled} onClick={onRetry}>
      <ArrowPathIcon className="size-4 shrink-0" aria-hidden="true" />{text.retry}
    </button>}
  </div>;
}
