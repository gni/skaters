import { useLocale } from '@/shared/i18n/locale';
import HorizontalScroll from '@/shared/ui/HorizontalScroll';
import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog as Dialog } from '@/shared/ui/PlatformDialog';
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline';
import ReauthenticateDialog from '../PrivateReauthenticateDialog';
import { ApiError, captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { useDelayedLoading } from '@/shared/ui/useDelayedLoading';
import * as api from '../index';
import { moderationMessages } from '../messages';
import type { Skatepark } from '@/shared/api/contracts';
import ParkCorrections from './ParkCorrections';
import AccountReports from './AccountReports';
import AuditEvents from './AuditEvents';
import ParkApprovalFields, { approvalDraft, approvalMetadata, type ApprovalDraft } from './ParkApprovalFields';

export default function AdminPage(props: { reviewerId: number; sessionEpoch: number; onAuthorizationLost: () => void }) {
  const { language } = useLocale();
  const text = moderationMessages(language);
  const [section, setSection] = useState<'pending' | 'corrections' | 'accounts' | 'audit'>('pending');
  return <>
    <nav aria-label={text.navReview} className="ds-container flex flex-wrap gap-2 pb-4">
      <button type="button" aria-pressed={section === 'pending'} className={`ds-btn ${section === 'pending' ? 'ds-btn-primary' : 'ds-btn-secondary'}`} onClick={() => setSection('pending')}>{text.adminPendingHeading}</button>
      <button type="button" aria-pressed={section === 'corrections'} className={`ds-btn ${section === 'corrections' ? 'ds-btn-primary' : 'ds-btn-secondary'}`} onClick={() => setSection('corrections')}>{text.adminCorrections}</button>
      <button type="button" aria-pressed={section === 'accounts'} className={`ds-btn ${section === 'accounts' ? 'ds-btn-primary' : 'ds-btn-secondary'}`} onClick={() => setSection('accounts')}>{text.adminAccountReports}</button>
      <button type="button" aria-pressed={section === 'audit'} className={`ds-btn ${section === 'audit' ? 'ds-btn-primary' : 'ds-btn-secondary'}`} onClick={() => setSection('audit')}>{text.adminAudit}</button>
    </nav>
    {section === 'pending' ? <AdminReview {...props} /> : section === 'corrections' ? <ParkCorrections {...props} /> : section === 'accounts' ? <AccountReports {...props} /> : <AuditEvents {...props} />}
  </>;
}

function AdminReview({ reviewerId, sessionEpoch, onAuthorizationLost }: { reviewerId: number; sessionEpoch: number; onAuthorizationLost: () => void }) {
  const { language, text: sharedText } = useLocale();
  const text = { ...sharedText, ...moderationMessages(language) };
  const queryClient = useQueryClient();
  const queryKey = accountQueryKey(reviewerId, 'admin', 'pending-skateparks');
  const pendingQuery = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api.getPendingSkateparks(pageParam, signal),
    getNextPageParam: page => page.nextBefore ?? undefined,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const authorized = sessionEpoch === getSessionGeneration();
  const data = readableQueryData(pendingQuery.data, pendingQuery.error, authorized);
  useEffect(() => {
    if (!authorized || (pendingQuery.error instanceof ApiError && [401, 403, 409].includes(pendingQuery.error.status))) {
      onAuthorizationLost();
    }
  }, [authorized, pendingQuery.error, onAuthorizationLost]);
  const pendingParks = data?.pages.flatMap(page => page.items) ?? [];
  const nextBefore = data?.pages.at(-1)?.nextBefore ?? null;
  const stale = data !== undefined && pendingQuery.isError;
  const status = data !== undefined ? 'ready' : pendingQuery.isFetching || pendingQuery.isPending ? 'loading' : 'error';
  const showSkeleton = useDelayedLoading(authorized && status === 'loading');
  const reviewAvailable = authorized && pendingQuery.isSuccess && !pendingQuery.isFetching;
  const moreStatus = pendingQuery.isFetchingNextPage
    ? 'loading'
    : pendingQuery.isFetchNextPageError ? 'error' : 'idle';
  const [selection, setSelectedPark] = useState<Skatepark | null>(null);
  const [draft, setDraft] = useState<ApprovalDraft | null>(null);
  const [approvalConfirmed, setApprovalConfirmed] = useState(false);
  const selectedPark = selection ? pendingParks.find(park => park.id === selection.id) ?? null : null;
  const [confirmIdentity, setConfirmIdentity] = useState(false);
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  useEffect(() => {
    if (selection && !selectedPark) {
      setSelectedPark(null);
      setDraft(null);
      setConfirmIdentity(false);
      setIdentityConfirmed(false);
    }
  }, [selection, selectedPark]);
  const reviewLock = useRef(false);
  const reviewMutation = useMutation({
    mutationKey: accountQueryKey(reviewerId, 'admin', 'review'),
    networkMode: 'always',
    retry: false,
    mutationFn: async (operation: { parkId: number; action: 'approve'; metadata: api.ParkApprovalMetadata } | { parkId: number; action: 'reject' }) => {
      if (operation.action === 'approve') await api.approveSkatepark(operation.parkId, operation.metadata);
      else await api.rejectPendingSkatepark(operation.parkId);
    },
  });
  const decision = reviewMutation.isPending ? reviewMutation.variables?.action ?? null : null;
  const [error, setError] = useState<{ detail?: string } | null>(null);
  const [notice, setNotice] = useState<{ park: string; action: 'approve' | 'reject' } | null>(null);

  function refreshPending() {
    void pendingQuery.refetch();
  }

  function loadMore() {
    if (!pendingQuery.hasNextPage || pendingQuery.isFetching) return;
    void pendingQuery.fetchNextPage({ cancelRefetch: false });
  }

  async function handleReview(action: 'approve' | 'reject') {
    if (!reviewAvailable || !selectedPark || reviewLock.current || decision !== null) return;
    const park = selectedPark;
    const metadata = draft ? approvalMetadata(draft) : null;
    if (action === 'approve' && (!metadata || !approvalConfirmed)) return;
    setApprovalConfirmed(false);
    const checkSession = captureSessionGeneration();
    reviewLock.current = true;
    setError(null);
    setIdentityConfirmed(false);
    try {
      if (action === 'approve' && metadata) await reviewMutation.mutateAsync({ parkId: park.id, action, metadata });
      else if (action === 'reject') await reviewMutation.mutateAsync({ parkId: park.id, action });
      else return;
      checkSession();
      setSelectedPark(null);
      setDraft(null);
      setNotice({ park: action === 'approve' && metadata ? metadata.name : park.name, action });
      await queryClient.cancelQueries({ queryKey, exact: true });
      checkSession();
      queryClient.setQueryData<typeof pendingQuery.data>(queryKey, previous => previous ? {
        ...previous,
        pages: previous.pages.map(page => ({ ...page, items: page.items.filter(item => item.id !== park.id) })),
      } : previous);
      void queryClient.invalidateQueries({ queryKey, exact: true });
    } catch (cause) {
      try { checkSession(); } catch { return; }
      if (cause instanceof ApiError && cause.status === 403 && cause.detail === 'recent_admin_auth_required') {
        setConfirmIdentity(true);
        return;
      }
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
        onAuthorizationLost();
        return;
      }
      if (cause instanceof ApiError && [404, 409].includes(cause.status)) {
        setError({ detail: text.adminApprovalChanged });
        await queryClient.invalidateQueries({ queryKey, exact: true });
        return;
      }
      setError({ detail: cause instanceof Error ? cause.message : undefined });
    } finally {
      reviewLock.current = false;
    }
  }
  return <section aria-labelledby="review-title" className="ds-container ds-grid ds-admin-layout">
    <header className="ds-page-header col-span-full">
      <div>
        <h1 id="review-title" className="ds-page-title">{text.navReview}</h1>
        <p className="ds-page-subtitle mt-2">{text.adminIntro}</p>
      </div>
      {reviewAvailable && nextBefore === null && <p className="ds-meta tabular-nums">{text.adminPendingCount.replace('{count}', () => pendingParks.length.toLocaleString(language))}</p>}
    </header>
    <p role="status" className={notice ? 'col-span-full wrap-break-word text-success' : 'sr-only'}>{notice && (notice.action === 'approve' ? text.adminParkApproved : text.adminParkRejected).replace('{park}', () => notice.park)}</p>
    <section aria-labelledby="pending-title" className="col-span-full">
      <h2 id="pending-title" className="sr-only">{text.adminPendingHeading}</h2>
      <RefreshNotice refreshing={data !== undefined && pendingQuery.isRefetching} stale={stale} error={pendingQuery.error} onRetry={refreshPending} />
      {status === 'error' ? (
        <div className="ds-alert flex flex-wrap items-center justify-between gap-3">
          <p role="alert">{rateLimitedErrorMessage(pendingQuery.error, text.adminLoadFailed)}</p>
          <button type="button" className="ds-btn ds-btn-secondary" onClick={refreshPending}>{text.retry}</button>
        </div>
      ) : status === 'ready' && !stale && pendingParks.length === 0 && nextBefore === null ? <div className="ds-empty-state">
        <p className="ds-h3">{text.adminEmpty}</p>
        <button type="button" className="ds-btn ds-btn-secondary mt-4" disabled={pendingQuery.isFetching || !authorized} onClick={refreshPending}>{text.adminRefresh}</button>
      </div> : (
        <HorizontalScroll className="ds-admin-table">
          {status === 'loading' && <p role="status" className="sr-only">{text.adminLoading}</p>}
          <table className="table-fixed" aria-busy={pendingQuery.isFetching}>
            <caption className="sr-only">{text.adminTableCaption}</caption>
            <thead className="bg-secondary"><tr><th scope="col">{text.logPark}</th><th scope="col" className="w-1/4">{text.country}</th><th scope="col" className="ds-admin-action"><span className="sr-only">{text.adminAction}</span></th></tr></thead>
            <tbody data-loading-placeholder={status === 'loading' && !showSkeleton ? 'waiting' : undefined}>
              {status === 'loading' ? Array.from({ length: 4 }, (_, index) => <tr key={index} aria-hidden="true">
                <td><span className="ds-skeleton block h-4 w-3/4" /></td><td><span className="ds-skeleton block h-3 w-1/2" /></td><td><span className="ds-skeleton block w-full min-h-[var(--ds-button-size)]" /></td>
              </tr>) : pendingParks.map(park => <tr key={park.id}>
                <th scope="row" className="wrap-anywhere font-semibold">{park.name}</th>
                <td className="ds-meta wrap-anywhere">{park.country_code || text.countryNotSet}</td>
                <td><button type="button" disabled={!reviewAvailable} aria-haspopup="dialog" aria-label={text.adminReviewPark.replace('{park}', () => park.name)} onClick={() => { setError(null); setNotice(null); setIdentityConfirmed(false); setApprovalConfirmed(false); setDraft(approvalDraft(park)); setSelectedPark(park); }} className="ds-btn ds-btn-secondary w-full">{text.adminReview}</button></td>
              </tr>)}
            </tbody>
          </table>
        </HorizontalScroll>
      )}
      {status === 'ready' && nextBefore !== null && <div className="mt-4">
        {moreStatus === 'error' && <p role="alert">{rateLimitedErrorMessage(pendingQuery.error, text.adminLoadFailed)}</p>}
        <button type="button" className="ds-btn ds-btn-secondary" disabled={pendingQuery.isFetching} onClick={() => void loadMore()}>
          {moreStatus === 'loading' ? text.adminLoading : moreStatus === 'error' ? text.retry : text.rideLoadMore}
        </button>
      </div>}
    </section>

    {selectedPark && confirmIdentity && <ReauthenticateDialog
      onClose={() => setConfirmIdentity(false)}
      onConfirmed={() => {
        setConfirmIdentity(false);
        setIdentityConfirmed(true);
      }}
    />}
    {selectedPark && !confirmIdentity && <Dialog open onClose={() => { if (!decision) setSelectedPark(null); }} className="relative z-50">
      <div className="workspace-scrim" aria-hidden="true" />
      <div className="ds-dialog-viewport overflow-y-auto md:p-4">
        <div className="flex min-h-full items-end justify-center md:items-center">
          <DialogPanel className="ds-modal ds-admin-dialog w-full max-w-lg rounded-t-xl rounded-b-none md:rounded-xl">
            <DialogTitle className="ds-h2 wrap-break-word">{selectedPark.name}</DialogTitle>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{text.adminVerifyHelp}</p>
            {identityConfirmed && <p role="status" className="mt-2 text-sm text-success">{text.reauthConfirmed}</p>}
            {draft && <ParkApprovalFields key={selectedPark.id} draft={draft} original={selectedPark} disabled={decision !== null || !reviewAvailable} onChange={next => { setDraft(next); setApprovalConfirmed(false); setError(null); }} />}
            <a target="_blank" rel="noopener noreferrer" href={`https://www.openstreetmap.org/?mlat=${selectedPark.latitude}&mlon=${selectedPark.longitude}#map=17/${selectedPark.latitude}/${selectedPark.longitude}`} className="mt-2 inline-flex items-center gap-2 text-sm font-medium text-accent-text underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-accent-ring pointer-coarse:min-h-[var(--ds-button-size)]">
              {text.adminOsm}<ArrowTopRightOnSquareIcon aria-hidden="true" className="size-4 shrink-0" />
            </a>
            <label className="mt-4 flex min-h-[var(--ds-button-size)] items-center gap-3 text-sm">
            <input type="checkbox" checked={approvalConfirmed} disabled={!reviewAvailable || decision !== null || !draft || !approvalMetadata(draft)} onChange={event => setApprovalConfirmed(event.target.checked)} />
            <span>{text.adminApprovalReviewed}</span>
          </label>
          {error && <p role="alert" className="mt-2 wrap-break-word text-sm text-danger">{error.detail ?? text.adminReviewFailed}</p>}
            <div className="mt-5 grid gap-2 border-t border-border pt-5 sm:flex sm:flex-wrap sm:justify-end">
              <button type="button" data-autofocus disabled={decision !== null} className="ds-btn ds-btn-secondary" onClick={() => setSelectedPark(null)}>{text.homeCancel}</button>
              <button type="button" disabled={!reviewAvailable || decision !== null} className="ds-btn ds-btn-danger" onClick={() => void handleReview('reject')}>{decision === 'reject' ? text.adminRejecting : text.adminReject}</button>
              <button type="button" disabled={!reviewAvailable || decision !== null || !approvalConfirmed || !draft || !approvalMetadata(draft)} className="ds-btn ds-btn-primary" onClick={() => void handleReview('approve')}>{decision === 'approve' ? text.adminApproving : text.adminApprovalConfirm}</button>
            </div>
          </DialogPanel>
        </div>
      </div>
    </Dialog>}
  </section>;
}
