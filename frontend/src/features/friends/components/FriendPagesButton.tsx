import { useAuth } from '@/features/auth';
import { useLocale } from '@/shared/i18n/locale';
import { ChevronDownIcon, ArrowPathIcon } from '@heroicons/react/24/outline';

export default function FriendPagesButton({ disabled = false, waiting = false }: { disabled?: boolean; waiting?: boolean }) {
  const { text } = useLocale();
  const { hasMoreFriends, friendsMoreStatus, loadMoreFriends } = useAuth();
  if (!hasMoreFriends) return null;
  const loading = friendsMoreStatus === 'loading';
  return <div className="flex justify-center py-2"><button type="button" className="ds-btn ds-btn-secondary gap-2 text-sm" disabled={disabled || waiting || loading} aria-busy={loading} data-action-waiting={waiting && !disabled && !loading ? 'true' : undefined}
    onClick={() => void loadMoreFriends()}>
    {loading ? text.logLoading : friendsMoreStatus === 'error' ? text.retry : text.rideLoadMore}
    {loading || friendsMoreStatus === 'error' ? <ArrowPathIcon className={`size-4 ${loading ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" /> : <ChevronDownIcon className="size-4" aria-hidden="true" />}
  </button></div>;
}
