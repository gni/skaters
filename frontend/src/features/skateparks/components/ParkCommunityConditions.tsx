import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowPathIcon, CheckIcon } from '@heroicons/react/24/outline';
import { useAuth } from '@/features/auth';
import { useLocale } from '@/shared/i18n/locale';
import { InfoHint } from '@/shared/ui/InfoHint';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { useConnectivityHint } from '@/shared/platform';
import { getParkConditions, reportParkConditions, type ParkConditionCreate } from '../api';
import ParkDetailSection from './ParkDetailSection';

const GROUPS = [
  { category: 'surface', options: ['dry', 'damp', 'wet'] },
  { category: 'attendance', options: ['quiet', 'moderate', 'busy'] },
  { category: 'equipment', options: ['no-visible-damage', 'damaged'] },
  { category: 'access', options: ['open', 'closed'] },
] as const;

export default function ParkCommunityConditions({ parkId }: { parkId: number }) {
  const { text } = useLocale();
  return <ParkDetailSection panelId="community-conditions" title={text.communityConditions}>
    <ConditionContent key={parkId} parkId={parkId} />
  </ParkDetailSection>;
}

function ConditionContent({ parkId }: { parkId: number }) {
  const { language, text } = useLocale();
  const { user, sessionCheckFailed, sessionEpoch, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const authorized = !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed && sessionEpoch !== null && sessionEpoch === getSessionGeneration();
  const owner = authorized ? user?.id : undefined;
  const connectivity = useConnectivityHint();
  const queryClient = useQueryClient();
  const [now, setNow] = useState(Date.now);
  const [draft, setDraft] = useState<ParkConditionCreate>({});
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<'success' | 'error' | null>(null);
  const [submissionError, setSubmissionError] = useState<unknown>(null);
  const submitting = useRef(false);
  const queryKey = accountQueryKey(owner ?? 0, 'skateparks', 'conditions', sessionEpoch, parkId);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getParkConditions(parkId, signal),
    enabled: owner !== undefined && connectivity !== 'offline',
    staleTime: 15000,
    refetchInterval: 30000,
    refetchIntervalInBackground: false,
    retry: false,
  });

  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 5000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  const categories = {
    surface: text.communitySurface,
    attendance: text.communityAttendance,
    equipment: text.communityEquipment,
    access: text.communityAccess,
  };
  const labels = {
    dry: text.communityDry,
    damp: text.communityDamp,
    wet: text.communityWet,
    quiet: text.communityQuiet,
    moderate: text.communityModerate,
    busy: text.communityBusy,
    'no-visible-damage': text.communityNoDamage,
    damaged: text.communityDamaged,
    open: text.communityOpen,
    closed: text.communityClosed,
  };
  const data = readableQueryData(query.data, query.error, owner !== undefined);
  const observations = data?.park_id === parkId
    ? data.conditions.filter(item => Date.parse(item.next_expiry_at) > now && Number.isFinite(Date.parse(item.observed_at)))
    : [];
  const canSubmit = owner !== undefined && connectivity !== 'offline' && Object.values(draft).some(Boolean) && !sending;
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' });

  async function submit() {
    if (!canSubmit || submitting.current) return;
    submitting.current = true;
    setSending(true);
    setFeedback(null);
    const checkSession = captureSessionGeneration();
    try {
      await queryClient.cancelQueries({ queryKey, exact: true });
      checkSession();
      const result = await reportParkConditions(parkId, draft);
      checkSession();
      await queryClient.cancelQueries({ queryKey, exact: true });
      checkSession();
      queryClient.setQueryData(queryKey, result);
      setNow(Date.now());
      setDraft({});
      setFeedback('success');
    } catch (error) {
      setSubmissionError(error);
      setFeedback('error');
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  if (owner === undefined) return <p className="ds-meta py-2">{user ? text.refreshSessionRequired : text.communitySignIn}</p>;

  return <div className="ds-community-conditions space-y-4 py-2">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold flex-1">{text.communityRecent}</h3>
      <InfoHint warning message={text.communityDisclaimer} />
      <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" disabled={query.isFetching || connectivity === 'offline'} aria-label={text.communityRefresh} onClick={() => void query.refetch()}><ArrowPathIcon className={`size-4${query.isFetching ? ' motion-safe:animate-spin' : ''}`} aria-hidden="true" /></button>
    </div>
    {connectivity === 'offline' && <p role="status" className="ds-meta">{text.communityOffline}</p>}
    {data !== undefined && <RefreshNotice refreshing={query.isRefetching} stale={query.isError} error={query.error} retryDisabled={connectivity === 'offline'} onRetry={() => { if (connectivity !== 'offline') void query.refetch(); }} />}
    {query.isError && data === undefined && <div className="space-y-2"><p role="alert" className="ds-meta">{rateLimitedErrorMessage(query.error, text.communityRefreshFailed)}</p><button type="button" className="ds-btn ds-btn-secondary" disabled={query.isFetching || connectivity === 'offline'} onClick={() => void query.refetch()}>{text.retry}</button></div>}
    <div className="grid grid-cols-2 gap-2" aria-busy={query.isFetching && data === undefined}>
      {GROUPS.map(({ category }) => {
        const reports = observations.filter(item => item.category === category);
        return <section key={category} className="ds-community-condition-tile min-w-0 rounded-lg border border-border p-3">
          <h4 className="text-xs font-medium text-ink-muted">{categories[category]}</h4>
          {reports.length ? <div className="mt-1 space-y-2">
            {reports.map(report => <div key={report.observation}>
              <p className="break-words text-sm font-medium">{labels[report.observation]}</p>
              <p className="text-[11px] leading-4 text-ink-muted tabular-nums">{(report.report_count === 1 ? text.communityReportOne : text.communityReportMany).replace('{count}', () => report.report_count.toLocaleString(language))}</p>
              <time className="text-[11px] leading-4 text-ink-muted" dateTime={report.observed_at}>{date.format(new Date(report.observed_at))}</time>
            </div>)}
            {reports.length > 1 && <p className="text-xs text-ink-muted">{text.communityConflicting}</p>}
          </div> : <p className="mt-1 text-sm text-ink-muted">{data !== undefined ? text.communityUnknown : query.isFetching ? text.communityLoading : text.communityUnavailable}</p>}
        </section>;
      })}
    </div>
    <form className="space-y-3 border-t border-border pt-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <h3 className="text-sm font-semibold">{text.communityReport}</h3>
      <p className="ds-meta">{text.communityReportPrivacy}</p>
      {GROUPS.map(({ category, options }) => <fieldset key={category} disabled={sending || connectivity === 'offline'}>
        <legend className="mb-2 text-xs font-medium text-ink-muted">{categories[category]}</legend>
        <div className="grid grid-cols-2 gap-2">
          {options.map(option => <button key={option} type="button" className="ds-btn ds-btn-secondary ds-community-condition-option" aria-pressed={draft[category] === option} onClick={() => {
            setFeedback(null);
            setDraft(previous => ({ ...previous, [category]: previous[category] === option ? undefined : option }));
          }}><span className="min-w-0 flex-1 text-start">{labels[option]}</span>{draft[category] === option && <CheckIcon className="size-4 shrink-0" aria-hidden="true" />}</button>)}
        </div>
      </fieldset>)}
      <button type="submit" className="ds-btn ds-btn-primary w-full" disabled={!canSubmit}>{sending ? text.communitySending : text.communitySubmit}</button>
      {feedback && <p role={feedback === 'error' ? 'alert' : 'status'} className="ds-meta">{feedback === 'success' ? text.communitySubmitted : rateLimitedErrorMessage(submissionError, text.communitySubmitFailed)}</p>}
    </form>
  </div>;
}
