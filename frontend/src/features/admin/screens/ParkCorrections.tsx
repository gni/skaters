import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import HorizontalScroll from '@/shared/ui/HorizontalScroll';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { ApiError, captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import { getParkCorrections, resolveParkCorrection, type ParkCorrectionReview, type ParkCorrectionDecision } from '../api';
import { moderationMessages } from '../messages';
import PrivateReauthenticateDialog from '../PrivateReauthenticateDialog';

type Props = { reviewerId: number; sessionEpoch: number; onAuthorizationLost: () => void };

export default function ParkCorrections({ reviewerId, sessionEpoch, onAuthorizationLost }: Props) {
  const { language, text: sharedText } = useLocale();
  const text = { ...sharedText, ...moderationMessages(language) };
  const queryClient = useQueryClient();
  const queryKey = accountQueryKey(reviewerId, 'admin', 'park-corrections');
  const authorized = sessionEpoch === getSessionGeneration();
  const query = useInfiniteQuery({ queryKey, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => getParkCorrections(pageParam, signal), getNextPageParam: page => page.nextBefore ?? undefined, enabled: authorized, networkMode: 'always', retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const data = readableQueryData(query.data, query.error, authorized);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [notice, setNotice] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);
  const lock = useRef(false);
  const active = useRef(true);
  const rows = [...new Map((data?.pages.flatMap(page => page.items) ?? []).map(row => [row.id, row])).values()];
  const selected = rows.find(row => row.id === selectedId);
  const available = authorized && query.isSuccess && !query.isFetching && !pending;
  const categories = { wrong_name: text.adminCorrectionName, wrong_location: text.adminCorrectionLocation, closed_or_demolished: text.adminCorrectionClosure, duplicate: text.adminCorrectionDuplicate };
  const states = { active: text.adminListingActive, closed: text.adminListingClosed, duplicate: text.adminListingDuplicate };
  const formatDate = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });

  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    if (!authorized || (query.error instanceof ApiError && [401, 403, 409].includes(query.error.status))) onAuthorizationLost();
  }, [authorized, query.error, onAuthorizationLost]);

  function close() {
    if (lock.current) return;
    setSelectedId(null);
    setReauth(false);
    setError(null);
  }

  async function resolve(decision: ParkCorrectionDecision) {
    if (!available || !selected || lock.current || (decision.action === 'apply' && (selected.stale || Date.parse(selected.expires_at) <= Date.now()))) return;
    lock.current = true;
    setPending(true);
    setError(null);
    setNotice(false);
    const checkSession = captureSessionGeneration();
    try {
      await resolveParkCorrection(selected.id, decision);
      checkSession();
      await queryClient.cancelQueries({ queryKey, exact: true });
      checkSession();
      queryClient.setQueryData<typeof query.data>(queryKey, previous => previous ? { ...previous, pages: previous.pages.map(page => ({ ...page, items: page.items.filter(row => row.id !== selected.id).map(row => decision.action === 'apply' && row.park.id === selected.park.id ? { ...row, stale: true } : row) })) } : previous);
      if (active.current) { setSelectedId(null); setNotice(true); }
      await queryClient.invalidateQueries({ queryKey, exact: true });
    } catch (cause) {
      try { checkSession(); } catch { return; }
      if (!active.current) return;
      if (cause instanceof ApiError && cause.status === 403 && cause.detail === 'recent_admin_auth_required') {
        setReauth(true);
      } else if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
        onAuthorizationLost();
      } else {
        setError(cause instanceof ApiError ? cause.message : text.adminCorrectionFailed);
        if (cause instanceof ApiError && [404, 409].includes(cause.status)) await queryClient.invalidateQueries({ queryKey, exact: true });
      }
    } finally {
      lock.current = false;
      if (active.current) setPending(false);
    }
  }

  if (!authorized) return null;
  return <section className="ds-container ds-grid ds-admin-layout" aria-labelledby="corrections-title">
    <header className="ds-page-header col-span-full"><div><h1 id="corrections-title" className="ds-page-title">{text.adminCorrections}</h1><p className="ds-page-subtitle mt-2">{text.adminCorrectionIntro}</p></div></header>
    <div className="col-span-full space-y-3">
      <p role="status" className={notice ? 'text-success' : 'sr-only'}>{notice ? text.adminCorrectionResolved : ''}</p>
      <RefreshNotice refreshing={data !== undefined && query.isRefetching} stale={data !== undefined && query.isError} error={query.error} onRetry={() => void query.refetch()} />
      <button type="button" className="ds-btn ds-btn-secondary" disabled={query.isFetching || pending} onClick={() => void query.refetch()}>{text.adminCorrectionRefresh}</button>
      {query.isPending && !data && <p role="status" className="ds-meta">{text.adminLoading}</p>}
      {query.isError && !data && <p role="alert" className="ds-alert">{rateLimitedErrorMessage(query.error, text.adminCorrectionFailed)}</p>}
      {data && rows.length === 0 && !query.isError && <p className="ds-empty-state">{text.adminCorrectionEmpty}</p>}
      {rows.length > 0 && <HorizontalScroll className="ds-admin-table"><table className="table-fixed"><caption className="sr-only">{text.adminCorrections}</caption><thead className="bg-secondary"><tr><th scope="col">{text.logPark}</th><th scope="col">{text.adminCorrectionCategory}</th><th scope="col" className="ds-admin-action"><span className="sr-only">{text.adminAction}</span></th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><th scope="row" className="wrap-anywhere">{row.park.name}</th><td className="wrap-anywhere">{categories[row.category]}{row.stale && <span className="block ds-meta">{text.adminCorrectionStale}</span>}</td><td><button type="button" className="ds-btn ds-btn-secondary w-full" disabled={!available} aria-haspopup="dialog" aria-label={text.adminReviewPark.replace('{park}', () => row.park.name)} onClick={() => { setError(null); setNotice(false); setSelectedId(row.id); }}>{text.adminReview}</button></td></tr>)}</tbody></table></HorizontalScroll>}
      {query.hasNextPage && <button type="button" className="ds-btn ds-btn-secondary" disabled={query.isFetching || pending} onClick={() => void query.fetchNextPage({ cancelRefetch: false })}>{query.isFetchingNextPage ? text.adminLoading : text.rideLoadMore}</button>}
    </div>
    {selected && reauth && <PrivateReauthenticateDialog onClose={() => setReauth(false)} onConfirmed={() => setReauth(false)} />}
    {selected && !reauth && <CorrectionDialog key={selected.id} report={selected} available={available} pending={pending} error={error} onClose={close} onResolve={decision => void resolve(decision)} formatDate={formatDate} categoryLabel={categories[selected.category]} stateLabels={states} />}
  </section>;
}

function CorrectionDialog({ report, available, pending, error, onClose, onResolve, formatDate, categoryLabel, stateLabels }: { report: ParkCorrectionReview; available: boolean; pending: boolean; error: string | null; onClose: () => void; onResolve: (decision: ParkCorrectionDecision) => void; formatDate: Intl.DateTimeFormat; categoryLabel: string; stateLabels: Record<ParkCorrectionReview['park']['listing_state'], string> }) {
  const { language, text: sharedText } = useLocale();
  const text = { ...sharedText, ...moderationMessages(language) };
  const [name, setName] = useState(report.suggested_name ?? report.park.name);
  const [latitude, setLatitude] = useState(String(report.suggested_latitude ?? report.park.latitude));
  const [longitude, setLongitude] = useState(String(report.suggested_longitude ?? report.park.longitude));
  const [state, setState] = useState<ParkCorrectionReview['park']['listing_state']>(report.category === 'duplicate' ? 'duplicate' : 'closed');
  const [confirmed, setConfirmed] = useState(false);
  const lat = Number(latitude), lon = Number(longitude);
  const validCoordinates = latitude.trim() !== '' && longitude.trim() !== '' && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const changed = report.category === 'wrong_name' ? name.trim() !== '' && name.trim() !== report.park.name && name.length <= 200 : report.category === 'wrong_location' ? validCoordinates && (lat !== report.park.latitude || lon !== report.park.longitude) : state !== report.park.listing_state;
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || !confirmed || report.stale || !changed || pending) return;
    const decision: ParkCorrectionDecision = report.category === 'wrong_name' ? { action: 'apply', name: name.trim() } : report.category === 'wrong_location' ? { action: 'apply', latitude: lat, longitude: lon } : { action: 'apply', listing_state: state };
    onResolve(decision);
  }
  return <PlatformDialog open onClose={onClose} className="relative z-50"><div aria-hidden="true" className="workspace-scrim" /><div className="ds-dialog-viewport overflow-y-auto md:p-4"><div className="flex min-h-full items-end justify-center md:items-center"><DialogPanel className="ds-modal w-full max-w-lg space-y-4 rounded-t-xl rounded-b-none md:rounded-xl" aria-busy={pending}>
    <DialogTitle className="ds-h2 wrap-anywhere">{report.park.name}</DialogTitle>
    <p className="ds-meta">{categoryLabel} · {formatDate.format(new Date(report.created_at))}</p>
    <p className="ds-body-text">{text.adminCorrectionHelp}</p>
    {report.note && <div><h3 className="ds-label">{text.adminCorrectionNote}</h3><p className="whitespace-pre-wrap wrap-anywhere text-sm">{report.note}</p></div>}
    <dl className="grid grid-cols-2 gap-3 text-sm"><div className="col-span-2"><dt className="ds-label">{text.adminCorrectionOriginal}</dt><dd className="wrap-anywhere">{report.reported_snapshot.name} · {stateLabels[report.reported_snapshot.listing_state]}</dd><dd className="tabular-nums">{report.reported_snapshot.latitude}, {report.reported_snapshot.longitude}</dd></div><div className="col-span-2"><dt className="ds-label">{text.adminCorrectionCurrent}</dt><dd className="wrap-anywhere">{report.park.name} · {stateLabels[report.park.listing_state]}</dd><dd className="tabular-nums">{report.park.latitude}, {report.park.longitude}</dd></div></dl>
    <a target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="inline-flex items-center gap-2 text-sm text-accent-text underline underline-offset-2" href={`https://www.openstreetmap.org/?mlat=${report.park.latitude}&mlon=${report.park.longitude}#map=17/${report.park.latitude}/${report.park.longitude}`}>{text.adminOsm}<ArrowTopRightOnSquareIcon className="size-4" aria-hidden="true" /></a>
    {report.stale && <p role="status" className="ds-alert">{text.adminCorrectionStaleHelp}</p>}
    <form className="ds-form" onSubmit={apply}>
      <fieldset disabled={pending || report.stale || !available} className="space-y-3">
        <legend className="ds-label">{text.adminCorrectionProposed}</legend>
        {report.category === 'wrong_name' ? <label className="ds-field"><span className="ds-label">{text.adminCorrectionName}</span><input className="ds-input" required maxLength={200} value={name} onChange={event => { setName(event.target.value); setConfirmed(false); }} /></label> : report.category === 'wrong_location' ? <div className="grid grid-cols-2 gap-3"><label className="ds-field"><span className="ds-label">{text.mapLatitude}</span><input className="ds-input" type="number" step="any" min={-90} max={90} required value={latitude} onChange={event => { setLatitude(event.target.value); setConfirmed(false); }} /></label><label className="ds-field"><span className="ds-label">{text.mapLongitude}</span><input className="ds-input" type="number" step="any" min={-180} max={180} required value={longitude} onChange={event => { setLongitude(event.target.value); setConfirmed(false); }} /></label></div> : <label className="ds-field"><span className="ds-label">{text.adminCorrectionCategory}</span><select className="ds-input" value={state} onChange={event => { const next = event.target.value; if (next === 'active' || next === 'closed' || next === 'duplicate') setState(next); setConfirmed(false); }}><option value="active">{stateLabels.active}</option><option value={report.category === 'duplicate' ? 'duplicate' : 'closed'}>{stateLabels[report.category === 'duplicate' ? 'duplicate' : 'closed']}</option></select></label>}
        <label className="flex min-h-[var(--ds-button-size)] items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{text.adminCorrectionConfirm}</label>
      </fieldset>
      {error && <p role="alert" className="ds-alert">{error}</p>}
      <div className="ds-form-footer flex-wrap"><button data-autofocus type="button" className="ds-btn ds-btn-secondary" disabled={pending} onClick={onClose}>{text.homeCancel}</button><button type="button" className="ds-btn ds-btn-secondary" disabled={!available || pending} onClick={() => onResolve({ action: 'dismiss' })}>{text.adminCorrectionDismiss}</button><button type="submit" className="ds-btn ds-btn-primary" disabled={!available || pending || report.stale || !changed || !confirmed}>{text.adminCorrectionApply}</button></div>
    </form>
  </DialogPanel></div></div></PlatformDialog>;
}
