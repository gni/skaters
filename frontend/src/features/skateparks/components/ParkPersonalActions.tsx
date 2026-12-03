import { CheckCircleIcon, PlusIcon, MinusIcon } from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';
import type { Skatepark } from '@/shared/api/contracts';
import { useLocale } from '@/shared/i18n/locale';
import { MAX_SESSION_STOPS, type useLocalSkateState } from '../localSkateState';
import ParkShare from './ParkShare';

type Props = {
  park: Skatepark;
  local: ReturnType<typeof useLocalSkateState>;
  favoriteAction: ReactNode;
  meetupAction?: ReactNode;
};

export default function ParkPersonalActions({ park, local, favoriteAction, meetupAction }: Props) {
  const { language, text } = useLocale();
  const verified = park.status === 'verified';
  const entry = local.state.parks[park.id];
  const skated = Boolean(entry?.skatedOn);
  const inSession = local.state.session.includes(park.id);
  const full = !inSession && local.state.session.length >= MAX_SESSION_STOPS;
  const date = entry?.skatedOn;
  const tile = 'ds-park-action-tile';

  return <div className="ds-park-personal">
    <div className="ds-park-action-grid" role="group" aria-label={text.parkPersonalActions}>
      {favoriteAction}
      <button type="button" className={tile} aria-pressed={skated} disabled={!verified} aria-label={`${skated ? text.skateUnmarkSkatedAction : text.skateMarkSkatedAction} · ${text.skateLocalOnly}`} title={text.skateLocalOnly} onClick={() => local.toggleMark(park, 'skated')}>
        <CheckCircleIcon aria-hidden="true" className="size-4 shrink-0" /><span>{skated ? text.skateSkated : text.skateMarkSkatedAction}</span>
      </button>
      <button type="button" className={tile} aria-pressed={inSession} aria-label={inSession ? text.skateRemoveSessionAction : text.skateAddSession} title={full ? text.skateSessionLimit : inSession ? text.skateRemoveSessionAction : text.skateAddSession} disabled={!verified || full} onClick={() => local.toggleSession(park)}>
        {inSession ? <MinusIcon aria-hidden="true" className="size-4 shrink-0" /> : <PlusIcon aria-hidden="true" className="size-4 shrink-0" />}<span>{inSession ? text.skateInSession : text.skateSession}</span>
      </button>
      {meetupAction}
    </div>
    <ParkShare key={park.id} park={park} />
    {verified && skated && date && <p className="ds-park-action-date ds-meta tabular-nums">{text.parkSkatedOn} <time dateTime={date}>{new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))}</time></p>}
    {verified && full && <p className="ds-meta">{text.skateSessionLimit}</p>}
    {local.storageFailed && <p role="status" className="ds-meta text-danger">{text.skateStorageFailed}</p>}
    {local.limitReached && <p role="status" className="ds-meta text-danger">{text.skateStorageLimit}</p>}
  </div>;
}
