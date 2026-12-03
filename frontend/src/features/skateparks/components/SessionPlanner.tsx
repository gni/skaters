import { useState } from 'react';
import { ArrowUpIcon, ArrowDownIcon, XMarkIcon, ShareIcon } from '@heroicons/react/24/outline';
import type { Skatepark } from '@/shared/api/contracts';
import { useLocale } from '@/shared/i18n/locale';
import { estimateSessionPush } from '../skateMath';
import { formatParkName } from '../formatParkName';
import { ToastNotice } from '@/shared/ui/ToastRegion';
import { InfoHint } from '@/shared/ui/InfoHint';

export type SessionStop = { id: number; park: Skatepark | null };
type Props = { stops: SessionStop[]; onMove: (id: number, direction: -1 | 1) => void; onRemove: (id: number) => void; onClear: () => void; onSelectStop?: (park: Skatepark) => void };

export default function SessionPlanner({ stops, onMove, onRemove, onClear, onSelectStop }: Props) {
  const { language, text } = useLocale();
  const [feedback, setFeedback] = useState<'copied' | 'shared' | 'manual' | null>(null);
  const [manualLink, setManualLink] = useState('');
  const [sharing, setSharing] = useState(false);
  const estimate = stops.every(stop => stop.park !== null) ? estimateSessionPush(stops.flatMap(stop => stop.park ? [stop.park] : [])) : null;
  const distance = new Intl.NumberFormat(language, { style: 'unit', unit: 'kilometer', maximumFractionDigits: 1 });

  async function shareSession() {
    if (!stops.length || sharing) return;
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('session', stops.map(stop => stop.id).join(','));
    const link = url.toString();
    setFeedback(null);
    setManualLink('');
    setSharing(true);
    try {
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: text.skateSession, url: link });
          setFeedback('shared');
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return;
        }
      }
      try {
        await navigator.clipboard.writeText(link);
        setFeedback('copied');
      } catch {
        setManualLink(link);
        setFeedback('manual');
      }
    } finally { setSharing(false); }
  }

  return <div className="space-y-3">
    {!stops.length ? <div className="ds-empty-state"><p>{text.skateSessionEmpty}</p></div> : <>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm tabular-nums">{text.skateSessionCount.replace('{count}', stops.length.toLocaleString(language))}{estimate && stops.length > 1 ? ` · ${text.skatePushEstimate.replace('{minutes}', estimate.minutes.toLocaleString(language)).replace('{distance}', distance.format(estimate.distanceKm))}` : ''}</p>
        {estimate && stops.length > 1 && <InfoHint message={text.skatePushExplanation} />}
      </div>
      <ol className="divide-y divide-border">
        {stops.map((stop, index) => <li key={stop.id} className="flex min-w-0 items-center gap-2 py-2">
          <span aria-hidden="true" className="w-5 shrink-0 text-center text-sm font-semibold tabular-nums">{index + 1}</span>
          <div className="min-w-0 flex-1">
            {stop.park && onSelectStop ? <button type="button" className="block min-h-[var(--ds-button-size)] w-full cursor-pointer rounded-sm text-start wrap-break-word text-sm font-semibold text-accent-text underline-offset-2 pointer-fine:hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-accent-ring" onClick={() => { if (stop.park) onSelectStop(stop.park); }}>{formatParkName(stop.park.name)}</button> : <p className="wrap-break-word text-sm font-semibold">{stop.park ? formatParkName(stop.park.name) : text.skateSessionUnknown.replace('{id}', String(stop.id))}</p>}
            {stop.park?.country_code && <p className="ds-meta">{stop.park.country_code}</p>}
          </div>
          <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" disabled={index === 0} aria-label={`${text.skateSessionMoveUp}: ${stop.park ? formatParkName(stop.park.name) : stop.id}`} onClick={() => onMove(stop.id, -1)}><ArrowUpIcon className="size-4" aria-hidden="true" /></button>
          <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" disabled={index === stops.length - 1} aria-label={`${text.skateSessionMoveDown}: ${stop.park ? formatParkName(stop.park.name) : stop.id}`} onClick={() => onMove(stop.id, 1)}><ArrowDownIcon className="size-4" aria-hidden="true" /></button>
          <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={`${text.skateSessionRemove}: ${stop.park ? formatParkName(stop.park.name) : stop.id}`} onClick={() => onRemove(stop.id)}><XMarkIcon className="size-4" aria-hidden="true" /></button>
        </li>)}
      </ol>
      {stops.some(stop => !stop.park) && <p className="ds-meta">{text.skateSessionUnresolved}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ds-btn ds-btn-primary" disabled={sharing} onClick={() => void shareSession()}><ShareIcon className="size-4" aria-hidden="true" />{text.skateSessionShare}</button>
        <button type="button" className="ds-btn ds-btn-secondary" onClick={() => { onClear(); setFeedback(null); setManualLink(''); }}>{text.skateSessionClear}</button>
      </div>
    </>}
    <div role="status" className={feedback === 'manual' ? 'ds-meta' : 'sr-only'}>{feedback === 'copied' ? text.skateSessionCopied : feedback === 'shared' ? text.skateSessionShared : feedback === 'manual' ? text.skateSessionCopyManual : ''}</div>
    {(feedback === 'copied' || feedback === 'shared') && <ToastNotice kind="success" duration={5000} announce={false} message={feedback === 'copied' ? text.skateSessionCopied : text.skateSessionShared} />}
    {manualLink && <input aria-label={text.skateSessionShare} className="ds-input w-full" readOnly value={manualLink} onFocus={event => event.currentTarget.select()} />}
  </div>;
}
