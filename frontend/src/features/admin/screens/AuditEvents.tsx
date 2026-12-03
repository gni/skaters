import { useEffect } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocale } from '@/shared/i18n/locale';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { ApiError, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import HorizontalScroll from '@/shared/ui/HorizontalScroll';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { getAuditEvents } from '../api';
import { moderationMessages } from '../messages';

type Props = { reviewerId: number; sessionEpoch: number; onAuthorizationLost: () => void };

export default function AuditEvents({ reviewerId, sessionEpoch, onAuthorizationLost }: Props) {
  const { language, text: sharedText } = useLocale();
  const text = { ...sharedText, ...moderationMessages(language) };
  const authorized = sessionEpoch === getSessionGeneration();
  const query = useInfiniteQuery({ queryKey: accountQueryKey(reviewerId, 'admin', 'audit-events'), initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => getAuditEvents(pageParam, signal), getNextPageParam: page => page.nextBefore ?? undefined, enabled: authorized, retry: false, gcTime: 0, networkMode: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false });
  const data = readableQueryData(query.data, query.error, authorized);
  const rows = [...new Map((data?.pages.flatMap(page => page.items) ?? []).map(row => [row.id, row])).values()];
  const formatDate = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'medium' });
  useEffect(() => { if (!authorized || (query.error instanceof ApiError && [401, 403, 409].includes(query.error.status))) onAuthorizationLost(); }, [authorized, query.error, onAuthorizationLost]);
  if (!authorized) return null;
  return <section className="ds-container ds-grid ds-admin-layout" aria-labelledby="audit-title">
    <header className="ds-page-header col-span-full"><div><h1 id="audit-title" className="ds-page-title">{text.adminAudit}</h1><p className="ds-page-subtitle mt-2">{text.adminAuditIntro}</p></div></header>
    <div className="col-span-full space-y-3">
      <RefreshNotice refreshing={data !== undefined && query.isRefetching} stale={data !== undefined && query.isError} error={query.error} onRetry={() => void query.refetch()} />
      <button type="button" className="ds-btn ds-btn-secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>{text.retry}</button>
      {query.isPending && !data && <p role="status" className="ds-meta">{text.adminLoading}</p>}
      {query.isError && !data && <p role="alert" className="ds-alert">{rateLimitedErrorMessage(query.error, text.adminAuditFailed)}</p>}
      {data && !rows.length && !query.isError && <p className="ds-empty-state">{text.adminAuditEmpty}</p>}
      {rows.length > 0 && <HorizontalScroll className="ds-admin-table"><table className="table-fixed"><caption className="sr-only">{text.adminAudit}</caption><thead className="bg-secondary"><tr><th scope="col">{text.adminAuditTime}</th><th scope="col">{text.adminAuditAction}</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><td className="tabular-nums"><time dateTime={row.occurred_at}>{formatDate.format(new Date(row.occurred_at))}</time></td><td className="wrap-anywhere">{Object.prototype.hasOwnProperty.call(text.adminAuditLabels, row.action) ? text.adminAuditLabels[row.action as keyof typeof text.adminAuditLabels] : row.action}</td></tr>)}</tbody></table></HorizontalScroll>}
      {query.hasNextPage && <button type="button" className="ds-btn ds-btn-secondary" disabled={query.isFetching} onClick={() => void query.fetchNextPage({ cancelRefetch: false })}>{query.isFetchingNextPage ? text.adminLoading : text.rideLoadMore}</button>}
    </div>
  </section>;
}
