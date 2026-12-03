import { useState } from 'react';
import { useLocale } from '@/shared/i18n/locale';
import { CheckInHistoryDialog } from '../components/CheckInHistoryDialog';
import { useInfiniteQuery } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { useDelayedLoading } from '@/shared/ui/useDelayedLoading';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowPathIcon, ArrowUpRightIcon, CalendarDaysIcon, MapIcon, MapPinIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { getLogbook } from '../api';
import { formatParkName } from '../formatParkName';
import type { LogbookEntry, Skatepark } from '@/shared/api/contracts';
import { useAuth } from '@/features/auth';
import { SegmentedControl } from '@/shared/ui/SegmentedControl';
import './logbook.css';

function VisitDate({ value, format, unavailable }: { value: string; format: Intl.DateTimeFormat; unavailable: string }) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? unavailable : <time dateTime={date.toISOString()}>{format.format(date)}</time>;
}

export default function LogbookPage() {
  const { user, sessionCheckFailed, sessionEpoch } = useAuth();
  if (!user || sessionCheckFailed || sessionEpoch === null) return null;
  return <LogbookHistory key={`${user.id}:${sessionEpoch}`} userId={user.id} />;
}

function LogbookHistory({ userId }: { userId: number }) {
  const { language, text } = useLocale();
  const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const authorized = user?.id === userId && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;

  const [managedPark, setManagedPark] = useState<Skatepark | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const sort = searchParams.get('sort') === 'visits' ? 'visits' : 'recent';
  function setSort(value: 'recent' | 'visits') {
    if (value === sort) return;
    const next = new URLSearchParams(searchParams);
    if (value === 'visits') next.set('sort', value);
    else next.delete('sort');
    setSearchParams(next, { replace: true, preventScrollReset: true });
  }
  const numberFormat = new Intl.NumberFormat(language);
  const dateFormat = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  const history = useInfiniteQuery({
    queryKey: accountQueryKey(userId, 'skateparks', 'logbook'),
    queryFn: ({ pageParam, signal }) => getLogbook(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextBefore ?? undefined,
    enabled: authorized,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = readableQueryData(history.data, history.error, authorized);
  const uniqueEntries = new Map<number, LogbookEntry>();
  for (const page of data?.pages ?? []) {
    for (const entry of page.items) {
      if (!uniqueEntries.has(entry.park.id)) uniqueEntries.set(entry.park.id, entry);
    }
  }
  const entries = [...uniqueEntries.values()];
  const visibleEntries = sort === 'visits' ? [...entries].sort((a, b) => b.total_visits - a.total_visits) : entries;
  const totalVisits = entries.reduce((total, entry) => total + entry.total_visits, 0);
  const loading = authorized && history.isPending;
  const showSkeleton = useDelayedLoading(loading);
  const failed = authorized && history.isError && data === undefined;
  const refreshFailed = data !== undefined && history.isError;
  const moreStatus = history.isFetchingNextPage ? 'loading' : history.isFetchNextPageError ? 'error' : 'idle';

  return (
    <section aria-labelledby="logbook-title" className="ds-container ds-logbook-layout ds-journal">
      <header className="ds-page-header">
        <div className="min-w-0">
          <h1 id="logbook-title" tabIndex={-1} className="ds-page-title">{text.navLogbook}</h1>
          <p className="ds-page-subtitle mt-1">{text.logSubtitle}</p>
        </div>
        {entries.length > 0 && <Link to="/" className="ds-btn ds-btn-secondary ds-journal-action"><MapIcon className="size-4" aria-hidden="true" />{text.logExploreMap}<ArrowUpRightIcon className="size-3.5" aria-hidden="true" /></Link>}
      </header>

      {!authorized && <p role="status" className="ds-meta">{text.refreshSessionRequired}</p>}
      <RefreshNotice refreshing={data !== undefined && history.isRefetching} stale={refreshFailed} error={history.error} onRetry={() => void history.refetch()} />
      {failed && <div className="ds-alert flex flex-wrap items-center justify-between gap-3">
        <p role="alert">{rateLimitedErrorMessage(history.error, text.logLoadFailed)}</p>
        <button type="button" className="ds-btn ds-btn-secondary" disabled={history.isFetching} onClick={() => { void history.refetch(); }}><ArrowPathIcon className="size-4" aria-hidden="true" />{history.isFetching ? text.logLoading : text.retry}</button>
      </div>}

      {authorized && !failed && (loading || entries.length > 0 || (data !== undefined && history.hasNextPage)) && <>
        <div className="ds-journal-overview ds-settings-group" aria-busy={loading} data-loading-placeholder={loading && !showSkeleton ? 'waiting' : undefined}>
          <dl className="ds-journal-metrics">
            <div className="ds-journal-metric">
              <dt><MapPinIcon aria-hidden="true" />{text.journalSpotsVisited}</dt>
              <dd>{loading ? <span className="ds-skeleton block h-8 w-12" /> : numberFormat.format(entries.length)}</dd>
            </div>
            <div className="ds-journal-metric">
              <dt><CalendarDaysIcon aria-hidden="true" />{text.logTotalVisits}</dt>
              <dd>{loading ? <span className="ds-skeleton block h-8 w-16" /> : numberFormat.format(totalVisits)}</dd>
            </div>
          </dl>
          {!loading && history.hasNextPage && <p className="ds-journal-note">{text.journalLoadedStats}</p>}
        </div>

        <section className="ds-journal-history" aria-labelledby="journal-history-title" aria-busy={loading} data-loading-placeholder={loading && !showSkeleton ? 'waiting' : undefined}>
          <header className="ds-journal-history-header">
            <div><h2 id="journal-history-title" className="ds-h2">{text.journalHistory}</h2><p>{text.journalHistoryHelp}</p></div>
            {!loading && <div className="min-w-0"><span id="journal-sort-label" className="sr-only">{text.journalSort}</span><SegmentedControl<'recent' | 'visits'> labelId="journal-sort-label" value={sort} onChange={setSort} options={[{ value: 'recent', label: text.journalSortRecent }, { value: 'visits', label: text.journalSortVisits }]} /></div>}
          </header>
          {loading && <p role="status" className="sr-only">{text.logLoading}</p>}
          <ul className="ds-journal-list">
            {loading ? Array.from({ length: 4 }, (_, index) => <li key={index} aria-hidden="true"><div className="ds-journal-row"><span className="ds-skeleton size-4 shrink-0" /><div className="ds-journal-spot-copy"><span className="ds-skeleton block h-4 w-2/3" /><span className="ds-skeleton mt-2 block h-3 w-1/3" /></div><div className="ds-journal-visit"><span className="ds-skeleton h-5 w-8" /><span className="ds-skeleton h-3 w-10" /></div><span className="ds-skeleton size-3.5 shrink-0" /></div></li>) : visibleEntries.map(entry => (
              <li key={entry.park.id}>
                <Link to={`/?park=${entry.park.id}`} state={{ journalPark: entry.park, journalAccountId: userId }} className="ds-journal-row ds-journal-link">
                <MapPinIcon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                <div className="ds-journal-spot-copy"><h3>{formatParkName(entry.park.name)}</h3><p><CalendarDaysIcon aria-hidden="true" /><span className="sr-only">{text.logLastVisit}: </span><VisitDate value={entry.last_visit} format={dateFormat} unavailable={text.logDateUnavailable} /></p></div>
                <div className="ds-journal-visit"><strong>{numberFormat.format(entry.total_visits)}</strong><span>{entry.total_visits === 1 ? text.journalVisit : text.journalVisits}</span></div>
                <ArrowUpRightIcon className="ds-journal-row-arrow" aria-hidden="true" />
                <span className="sr-only">{text.journalViewOnMap}</span>
                </Link>
                <div className="flex justify-end px-3 pb-2">
                  <button type="button" className="ds-btn ds-btn-ghost" disabled={!authorized || history.isFetching} aria-label={`${text.checkInManageVisits}: ${formatParkName(entry.park.name)}`} onClick={() => setManagedPark(entry.park)}>{text.checkInManageVisits}</button>
                </div>
              </li>
            ))}
          </ul>
          {history.hasNextPage && <footer className="ds-journal-footer">
            {moreStatus === 'error' && <p role="alert">{rateLimitedErrorMessage(history.error, text.logLoadFailed)}</p>}
            <button type="button" className="ds-btn ds-btn-secondary ds-journal-action" disabled={history.isFetching} onClick={() => { if (!history.isFetching) void history.fetchNextPage({ cancelRefetch: false }); }}>{moreStatus === 'loading' ? text.logLoading : moreStatus === 'error' ? text.retry : text.rideLoadMore}<ChevronDownIcon className="size-4" aria-hidden="true" /></button>
          </footer>}
        </section>
      </>}

      {authorized && !failed && !refreshFailed && !loading && entries.length === 0 && !history.hasNextPage && <div className="ds-empty-state border-t border-border">
        <h2 className="ds-h2">{text.logEmpty}</h2>
        <p>{text.logEmptyHelp}</p>
        <Link to="/" className="ds-btn ds-btn-primary ds-journal-action">{text.logExploreMap}<ArrowUpRightIcon className="size-4" aria-hidden="true" /></Link>
      </div>}
      {managedPark && authorized && <CheckInHistoryDialog key={managedPark.id} park={managedPark} accountId={userId} onClose={() => {
        const parkId = managedPark.id;
        setManagedPark(null);
        if (!entries.some(entry => entry.park.id === parkId)) window.requestAnimationFrame(() => document.getElementById('logbook-title')?.focus());
      }} />}
    </section>
  );
}
