import { useLocale } from '@/shared/i18n/locale';
import { useClientUpgradeStatus } from '@/shared/api/useClientUpgradeStatus';

export default function ClientUpgradeNotice() {
  const { text } = useLocale();
  const status = useClientUpgradeStatus();
  if (status !== 'required' && status !== 'recommended') return null;
  return <div role="status" className="shrink-0 border-b border-border bg-surface px-4 py-2 text-sm text-ink">
    {status === 'required' ? text.clientUpgradeRequiredNotice : text.clientUpgradeRecommended}
  </div>;
}
