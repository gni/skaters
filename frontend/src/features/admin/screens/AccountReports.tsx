import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { useLocale } from '@/shared/i18n/locale';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import HorizontalScroll from '@/shared/ui/HorizontalScroll';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { ApiError, captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import { getAccountReports, resolveAccountReport, type AccountAbuseDecision } from '../api';
import { moderationMessages } from '../messages';
import PrivateReauthenticateDialog from '../PrivateReauthenticateDialog';

type Props = { reviewerId: number; sessionEpoch: number; onAuthorizationLost: () => void };

export default function AccountReports({ reviewerId, sessionEpoch, onAuthorizationLost }: Props) {
  const { language, text: sharedText } = useLocale();
  const text = { ...sharedText, ...moderationMessages(language) };
  const client = useQueryClient();
  const key = accountQueryKey(reviewerId, 'admin', 'account-reports');
  const authorized = sessionEpoch === getSessionGeneration();
  const query = useInfiniteQuery({ queryKey: key, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => getAccountReports(pageParam, signal), getNextPageParam: page => page.nextBefore ?? undefined, enabled: authorized, retry: false, networkMode: 'always', gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const data = readableQueryData(query.data, query.error, authorized);
  const rows = [...new Map((data?.pages.flatMap(page => page.items) ?? []).map(item => [item.id, item])).values()];
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selected = rows.find(row => row.id === selectedId);
  const [pending, setPending] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reauth, setReauth] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const mounted = useRef(true);
  const available = authorized && query.isSuccess && !query.isFetching && !pending;
  const categoryLabel = (category: string) => category === 'abusive_username' ? text.adminAccountUsername : text.adminAccountSpam;
  const formatDate = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!authorized || (query.error instanceof ApiError && [401, 403, 409].includes(query.error.status))) onAuthorizationLost();
  }, [authorized, query.error, onAuthorizationLost]);
  useEffect(() => {
    if (selectedId !== null && !selected && !query.isFetching) { setSelectedId(null); setConfirmed(false); setReauth(false); }
  }, [selectedId, selected, query.isFetching]);
  useEffect(() => { setConfirmed(false); }, [selected?.id, selected?.current_username, selected?.target_active]);

  function close() {
    if (lock.current) return;
    setSelectedId(null); setConfirmed(false); setReauth(false); setError('');
  }

  async function resolve(action: AccountAbuseDecision['action']) {
    if (!selected || !available || lock.current || (action === 'contain' && (!confirmed || !selected.target_active))) return;
    lock.current = true;
    setPending(true); setConfirmed(false); setError(''); setNotice('');
    const checkSession = captureSessionGeneration();
    try {
      await resolveAccountReport(selected.id, { action });
      checkSession();
      await client.cancelQueries({ queryKey: key, exact: true });
      checkSession();
      client.setQueryData<typeof query.data>(key, previous => previous ? { ...previous, pages: previous.pages.map(page => ({ ...page, items: page.items.filter(row => row.id !== selected.id).map(row => action === 'contain' && row.target_id === selected.target_id ? { ...row, target_active: false } : row) })) } : previous);
      if (mounted.current) { setSelectedId(null); setNotice(action === 'contain' ? text.adminAccountContained : text.adminAccountReportsResolved); }
      await client.invalidateQueries({ queryKey: key, exact: true });
    } catch (cause) {
      try { checkSession(); } catch { return; }
      if (!mounted.current) return;
      if (cause instanceof ApiError && cause.status === 403 && cause.detail === 'recent_admin_auth_required') setReauth(true);
      else if (cause instanceof ApiError && [401, 403].includes(cause.status)) onAuthorizationLost();
      else {
        setError(cause instanceof ApiError && [404, 409].includes(cause.status) ? text.adminAccountReportGone : rateLimitedErrorMessage(cause, text.adminAccountReportsFailed));
        if (cause instanceof ApiError && [404, 409].includes(cause.status)) await client.invalidateQueries({ queryKey: key, exact: true });
      }
    } finally { lock.current = false; if (mounted.current) setPending(false); }
  }

  if (!authorized) return null;
  return <section className="ds-container ds-grid ds-admin-layout" aria-labelledby="account-reports-title">
    <header className="ds-page-header col-span-full"><div><h1 id="account-reports-title" className="ds-page-title">{text.adminAccountReports}</h1><p className="ds-page-subtitle mt-2">{text.adminAccountReportsIntro}</p></div></header>
    <div className="col-span-full space-y-3">
      <p role="status" className={notice ? 'text-success' : 'sr-only'}>{notice}</p>
      <RefreshNotice refreshing={data !== undefined && query.isRefetching} stale={data !== undefined && query.isError} error={query.error} onRetry={() => void query.refetch()} />
      <button type="button" className="ds-btn ds-btn-secondary" disabled={query.isFetching || pending} onClick={() => void query.refetch()}>{text.adminCorrectionRefresh}</button>
      {query.isPending && !data && <p role="status" className="ds-meta">{text.adminLoading}</p>}
      {query.isError && !data && <p role="alert" className="ds-alert">{rateLimitedErrorMessage(query.error, text.adminAccountReportsFailed)}</p>}
      {data && rows.length === 0 && !query.isError && <p className="ds-empty-state">{text.adminAccountReportsEmpty}</p>}
      {rows.length > 0 && <HorizontalScroll className="ds-admin-table"><table className="table-fixed"><caption className="sr-only">{text.adminAccountReports}</caption><thead className="bg-secondary"><tr><th scope="col">{text.adminAccountCurrentName}</th><th scope="col">{text.adminCorrectionCategory}</th><th scope="col" className="ds-admin-action"><span className="sr-only">{text.adminAction}</span></th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><th scope="row" className="wrap-anywhere">{row.current_username || `#${row.target_id}`}<span className="block ds-meta">{row.target_active ? text.adminAccountActive : text.adminAccountInactive}</span></th><td className="wrap-anywhere">{categoryLabel(row.category)}</td><td><button type="button" className="ds-btn ds-btn-secondary w-full" disabled={!available} aria-haspopup="dialog" onClick={() => { setSelectedId(row.id); setConfirmed(false); setError(''); setNotice(''); }}>{text.adminReview}</button></td></tr>)}</tbody></table></HorizontalScroll>}
      {query.hasNextPage && <button type="button" className="ds-btn ds-btn-secondary" disabled={query.isFetching || pending} onClick={() => void query.fetchNextPage({ cancelRefetch: false })}>{query.isFetchingNextPage ? text.adminLoading : text.rideLoadMore}</button>}
      {!selected && error && <p role="alert" className="ds-alert">{error}</p>}
    </div>
    {selected && reauth && <PrivateReauthenticateDialog onClose={() => setReauth(false)} onConfirmed={() => { setReauth(false); setError(''); }} />}
    {selected && !reauth && <PlatformDialog open onClose={close} className="relative z-50"><div className="workspace-scrim" aria-hidden="true" /><div className="ds-dialog-viewport overflow-y-auto md:p-4"><div className="flex min-h-full items-end justify-center md:items-center"><DialogPanel className="ds-modal w-full max-w-lg space-y-4 rounded-t-xl rounded-b-none md:rounded-xl" aria-busy={pending}>
      <DialogTitle className="ds-h2">{text.adminReview}: #{selected.target_id}</DialogTitle>
      <dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="ds-meta">{text.adminAccountReportedName}</dt><dd className="wrap-anywhere">{selected.reported_username || '-'}</dd></div><div><dt className="ds-meta">{text.adminAccountCurrentName}</dt><dd className="wrap-anywhere">{selected.current_username || '-'}</dd></div><div><dt className="ds-meta">{text.adminCorrectionCategory}</dt><dd>{categoryLabel(selected.category)}</dd></div><div><dt className="ds-meta">{text.adminAuditTime}</dt><dd>{formatDate.format(new Date(selected.created_at))}</dd></div></dl>
      <p className="ds-meta">{selected.target_active ? text.adminAccountActive : text.adminAccountInactive}</p>
      <div><h3 className="ds-label">{text.adminCorrectionNote}</h3><p className="whitespace-pre-wrap wrap-anywhere text-sm">{selected.note || '-'}</p></div>
      {selected.target_active && <div className="space-y-3 border-t border-border pt-3"><p className="ds-meta">{text.adminAccountContainHelp}</p><label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 shrink-0" checked={confirmed} disabled={!available} onChange={event => setConfirmed(event.target.checked)} /><span>{text.adminAccountContainConfirm}</span></label></div>}
      {error && <p role="alert" className="ds-alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2"><button type="button" data-autofocus className="ds-btn ds-btn-secondary" disabled={pending} onClick={close}>{text.homeCancel}</button><button type="button" className="ds-btn ds-btn-secondary" disabled={!available} onClick={() => void resolve('dismiss')}>{text.adminCorrectionDismiss}</button>{selected.target_active && <button type="button" className="ds-btn ds-btn-danger" disabled={!available || !confirmed} onClick={() => void resolve('contain')}>{text.adminAccountContain}</button>}</div>
    </DialogPanel></div></div></PlatformDialog>}
  </section>;
}
