import { useEffect, useState } from 'react';
import type { Skatepark } from '@/shared/api/contracts';
import { useLocale } from '@/shared/i18n/locale';
import { readRecentPublicParks } from '../recentParkCache';
import { formatParkName } from '../formatParkName';

const PAGE_SIZE = 30;

/** Read-only public data, independent of authentication and private queries. */
export default function OfflinePublicParks() {
  const { language, text } = useLocale();
  const [parks, setParks] = useState<Skatepark[] | null>(null);
  const [visible, setVisible] = useState(PAGE_SIZE);
  useEffect(() => {
    let active = true;
    void readRecentPublicParks().then(rows => { if (active) setParks(rows); });
    return () => { active = false; };
  }, []);
  const sorted = parks ? [...parks].sort((a, b) => a.name.localeCompare(b.name, language) || a.id - b.id) : [];
  return <section className="space-y-3" aria-labelledby="offline-public-parks-title">
    <h2 id="offline-public-parks-title" className="ds-h2">{text.offlinePublicParks}</h2>
    <p className="ds-body-text">{text.offlinePublicParksHelp}</p>
    {parks === null ? <p role="status" className="ds-meta">{text.loadingPage}</p> : sorted.length === 0 ? <p className="ds-meta">{text.offlinePublicParksEmpty}</p> : <ul className="divide-y divide-border">
      {sorted.slice(0, visible).map(park => <li key={park.id} className="space-y-1 py-2"><p className="wrap-anywhere text-sm font-medium text-ink">{formatParkName(park.name)}</p><p className="ds-meta tabular-nums">{[park.country_code, park.latitude.toFixed(5), park.longitude.toFixed(5)].filter(Boolean).join(' · ')}</p>{park.listing_state !== 'active' && <p className="ds-meta">{park.listing_state === 'closed' ? text.parkListingClosed : text.parkListingDuplicate}</p>}</li>)}
    </ul>}
    {sorted.length > visible && <button type="button" className="ds-btn ds-btn-secondary" onClick={() => setVisible(previous => previous + PAGE_SIZE)}>{text.rideLoadMore}</button>}
  </section>;
}
