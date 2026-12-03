import L from 'leaflet';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleMarker, MapContainer, Tooltip, useMap } from 'react-leaflet';
import { foregroundLocation, isLocationContextTrusted, platformLifecycle } from '@/shared/platform';
import MapContainerResize from './MapContainerResize';
import { useLocale } from '@/shared/i18n/locale';
import { normalizeSearch } from '@/shared/utils/unicode';
import { SearchField } from '@/shared/ui/SearchField';
import type { OfflinePark } from '@/shared/platform/native/offlineParks';
import type { OfflineMapBridge } from '@/shared/platform/native/offlineMapBridge';
import type { OfflineMapPackage } from '@/shared/platform/native/offlineMaps';
import OfflinePackageTiles from './OfflinePackageTiles';
import { OpenStreetMapAttribution } from './OpenStreetMapTiles';

interface OfflineRegionMapProps {
  bridge: OfflineMapBridge;
  entry: OfflineMapPackage;
  unavailableLabel: string;
}

export default function OfflineRegionMap(props: OfflineRegionMapProps) {
  const { entry } = props;
  return <RegionViewer key={`${entry.id}:${entry.version}:${entry.sha256}`} {...props} />;
}

type ParkDataset =
  | { state: 'loading' | 'unavailable' | 'error' }
  | { state: 'ready'; parks: readonly OfflinePark[] };


const PAGE_SIZE = 50;
const MAX_VISIBLE_MARKERS = 250;

function VisibleParkMarkers({ parks, selectedId, onSelect }: {
  parks: readonly OfflinePark[];
  selectedId: number | undefined;
  onSelect: (park: OfflinePark) => void;
}) {
  const map = useMap();
  const [viewport, setViewport] = useState(() => map.getBounds());

  useEffect(() => {
    const update = () => setViewport(map.getBounds());
    map.on('moveend zoomend resize', update);
    update();
    return () => { map.off('moveend zoomend resize', update); };
  }, [map]);

  const visible = useMemo(() => {
    const candidates = parks.filter(park => viewport.contains([park.latitude, park.longitude]));
    const markers = candidates.slice(0, MAX_VISIBLE_MARKERS);
    const selected = candidates.find(park => park.id === selectedId);
    if (selected && !markers.some(park => park.id === selected.id)) {
      markers[markers.length - 1] = selected;
    }
    return markers;
  }, [parks, viewport, selectedId]);

  return <>{visible.map(park => <CircleMarker
    key={park.id}
    center={[park.latitude, park.longitude]}
    radius={selectedId === park.id ? 9 : 5}
    pathOptions={{ weight: selectedId === park.id ? 4 : 2, fillOpacity: 0.8 }}
    eventHandlers={{ click: () => onSelect(park) }}
  />)}</>;
}

function FocusPark({ park, maxZoom, revision }: { park: OfflinePark | null; maxZoom: number; revision: number }) {
  const map = useMap();
  useEffect(() => {
    if (!park) return;
    map.setView([park.latitude, park.longitude], Math.min(maxZoom, Math.max(map.getZoom(), 15)), { animate: false });
  }, [map, park, maxZoom, revision]);
  return null;
}

function RegionViewer({ bridge, entry, unavailableLabel }: OfflineRegionMapProps) {
  const { language, text } = useLocale();
  const searchRef = useRef<HTMLInputElement>(null);
  const [dataset, setDataset] = useState<ParkDataset>({ state: 'loading' });
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<OfflinePark | null>(null);
  const [page, setPage] = useState(0);
  const [focusRevision, setFocusRevision] = useState(0);
  const mapRegionRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLUListElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [tileRevision, setTileRevision] = useState(0);
  const mapRef = useRef<L.Map>(null);
  const positionRequest = useRef(0);
  const [localPosition, setLocalPosition] = useState<{ coordinates: [number, number]; accuracy: number } | null>(null);
  const [positionStatus, setPositionStatus] = useState<'idle' | 'loading' | 'error' | 'denied' | 'outside'>('idle');
  const positioningAvailable = foregroundLocation.isAvailable() && isLocationContextTrusted();

  useEffect(() => {
    const clearPosition = () => {
      positionRequest.current += 1;
      setLocalPosition(null);
      setPositionStatus('idle');
    };
    const releaseVisibility = platformLifecycle.onVisibilityChange(() => {
      if (platformLifecycle.isHidden()) clearPosition();
    });
    const releaseHide = platformLifecycle.onPageHide(clearPosition);
    return () => {
      positionRequest.current += 1;
      releaseVisibility();
      releaseHide();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setDataset({ state: 'loading' });
    setSelected(null);
    setPage(0);
    void bridge.parks(entry, controller.signal).then(parks => {
      if (controller.signal.aborted) return;
      setDataset(parks === null ? { state: 'unavailable' } : { state: 'ready', parks });
    }).catch(() => {
      if (!controller.signal.aborted) setDataset({ state: 'error' });
    });
    return () => controller.abort();
  }, [bridge, entry, revision]);

  const matches = useMemo(() => {
    if (dataset.state !== 'ready') return [];
    const search = normalizeSearch(query);
    return dataset.parks.filter(park => normalizeSearch(park.name).includes(search));
  }, [dataset, query]);

  const selectPark = useCallback((park: OfflinePark) => {
    setSelected(park);
    setFocusRevision(value => value + 1);
    const index = matches.findIndex(candidate => candidate.id === park.id);
    if (index >= 0) setPage(Math.floor(index / PAGE_SIZE));
  }, [matches]);

  function changeQuery(value: string) {
    setQuery(value);
    setSelected(null);
    setPage(0);
  }
  const pageCount = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const pageIndex = Math.min(page, pageCount - 1);
  useEffect(() => {
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
  }, [pageIndex, query]);

  const [west, south, east, north] = entry.bounds;
  const bounds = useMemo(() => L.latLngBounds([south, west], [north, east]), [south, west, north, east]);

  const onTileUnavailable = useCallback(() => setUnavailable(true), []);

  function locateInRegion() {
    if (!positioningAvailable || platformLifecycle.isHidden() || positionStatus === 'loading') return;
    const request = ++positionRequest.current;
    const isCurrent = () => positionRequest.current === request && !platformLifecycle.isHidden();
    setLocalPosition(null);
    setPositionStatus('loading');
    const fail = () => { if (isCurrent()) setPositionStatus('error'); };
    try {
      foregroundLocation.getCurrentPosition(({ coords }) => {
        if (!isCurrent()) return;
        const { latitude, longitude, accuracy } = coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || !Number.isFinite(accuracy) || accuracy < 0) {
          fail();
          return;
        }
        const coordinates: [number, number] = [latitude, longitude];
        if (!bounds.contains(coordinates)) {
          setPositionStatus('outside');
          return;
        }
        setLocalPosition({ coordinates, accuracy });
        setPositionStatus('idle');
        mapRef.current?.setView(coordinates, Math.min(entry.maxZoom, Math.max(entry.minZoom, 15)), { animate: false });
      }, error => { if (isCurrent()) setPositionStatus(error.code === 1 ? 'denied' : 'error'); }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 0 });
    } catch { fail(); }
  }

  return <section aria-label={entry.name} className="space-y-2">
    <p className="text-sm text-ink-muted">{text.offlineMapsNavigationNote}</p>
    {positioningAvailable && <div className="space-y-2">
      <p className="text-sm text-ink-muted">{text.offlinePositionPrivacy}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ds-btn ds-btn-secondary" disabled={positionStatus === 'loading'} onClick={locateInRegion}>{positionStatus === 'loading' ? text.findingLocation : text.showLocation}</button>
        {(localPosition || positionStatus === 'loading') && <button type="button" className="ds-btn ds-btn-secondary" onClick={() => {
          positionRequest.current += 1;
          setLocalPosition(null);
          setPositionStatus('idle');
        }}>{text.offlinePositionClear}</button>}
      </div>
      {positionStatus === 'error' && <p role="status" className="text-sm text-ink-muted">{text.locationFailed}</p>}
      {positionStatus === 'denied' && <p role="status" className="text-sm text-ink-muted">{text.offlinePositionDenied}</p>}
      {positionStatus === 'outside' && <p role="status" className="text-sm text-ink-muted">{text.offlinePositionOutside}</p>}
      {localPosition && <p role="status" className="text-sm text-ink-muted">{text.offlinePositionAccuracy.replace('{meters}', Math.ceil(localPosition.accuracy).toLocaleString(language))}</p>}
    </div>}
    {!positioningAvailable && <p className="ds-meta">{text.offlinePositionUnavailable}</p>}
    <div ref={mapRegionRef} tabIndex={-1} role="region" aria-label={text.offlineMapsView} className="h-[min(60dvh,32rem)] min-h-64 overflow-hidden rounded-xl border border-border">
      <MapContainer
        ref={mapRef}
        bounds={bounds}
        maxBounds={bounds}
        minZoom={entry.minZoom}
        maxZoom={entry.maxZoom}
        attributionControl={false}
        scrollWheelZoom={false}
        preferCanvas={true}
        className="dreamer-black-map h-full w-full"
      >
        <OfflinePackageTiles key={tileRevision} bridge={bridge} entry={entry} onTileUnavailable={onTileUnavailable} />
        <VisibleParkMarkers parks={matches} selectedId={selected?.id} onSelect={selectPark} />
        {localPosition && <CircleMarker center={localPosition.coordinates} radius={8} pathOptions={{ color: 'var(--ds-surface-overlay)', fillColor: 'var(--ds-accent)', weight: 3, fillOpacity: 1 }}>
          <Tooltip permanent direction="top">{text.offlinePositionLabel}</Tooltip>
        </CircleMarker>}
        <MapContainerResize />
        <FocusPark park={selected} maxZoom={entry.maxZoom} revision={focusRevision} />
        <OpenStreetMapAttribution />
      </MapContainer>
    </div>
    {unavailable && <div className="flex flex-wrap items-center justify-between gap-2">
      <p role="status" className="text-sm text-ink-muted">{unavailableLabel}</p>
      <button type="button" className="ds-btn ds-btn-secondary" onClick={() => {
        setUnavailable(false);
        setTileRevision(value => value + 1);
      }}>{text.mapTilesRetryLocal}</button>
    </div>}
    <section className="space-y-3" aria-label={text.offlineParksTitle}>
      <h3 className="font-semibold">{text.offlineParksTitle}</h3>
      {dataset.state === 'loading' && <p role="status" className="text-sm text-ink-muted">{text.offlineParksLoading}</p>}
      {dataset.state === 'unavailable' && <p className="text-sm text-ink-muted">{text.offlineParksUnavailable}</p>}
      {dataset.state === 'error' && <div className="space-y-2">
        <p role="alert" className="text-sm text-danger">{text.offlineParksFailed}</p>
        <button type="button" className="ds-btn ds-btn-secondary" onClick={() => setRevision(value => value + 1)}>{text.retry}</button>
      </div>}
      {dataset.state === 'ready' && (dataset.parks.length === 0 ? <p className="text-sm text-ink-muted">{text.offlineParksEmpty}</p> : <>
        <p className="text-sm text-ink-muted">{text.offlineParksSnapshot}</p>
        <label className="block space-y-1">
          <span className="text-sm font-medium">{text.offlineParksSearch}</span>
          <SearchField><input ref={searchRef} type="search" enterKeyHint="done" autoComplete="off" value={query} maxLength={256} onChange={event => changeQuery(event.target.value)} className="ds-input w-full" /></SearchField>
        </label>
        <p role="status" className="text-sm tabular-nums text-ink-muted">{text.offlineParksMatches}: {matches.length.toLocaleString(language)} / {dataset.parks.length.toLocaleString(language)}</p>
        <p className="text-xs text-ink-muted">{text.offlineParksMarkerLimit}</p>
        {selected && <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words font-medium">{selected.name}</p>
          <button type="button" className="ds-btn ds-btn-secondary" onClick={() => {
            setFocusRevision(value => value + 1);
            mapRegionRef.current?.scrollIntoView({ block: 'start', behavior: 'auto' });
            mapRegionRef.current?.focus({ preventScroll: true });
          }}>{text.offlineParksShowOnMap}</button>
        </div>}
        {matches.length === 0 ? <div className="space-y-2"><p className="text-sm text-ink-muted">{text.offlineParksNoMatches}</p><button type="button" className="ds-btn ds-btn-secondary" onClick={() => { changeQuery(''); searchRef.current?.focus(); }}>{text.offlineParksClearSearch}</button></div> : <ul ref={resultsRef} className="max-h-72 overflow-y-auto overscroll-contain rounded-lg border border-border">
          {matches.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE).map(park => <li key={park.id} className="border-b border-border last:border-b-0">
            <button type="button" aria-pressed={selected?.id === park.id} onClick={() => selectPark(park)} className="flex min-h-[var(--ds-button-size)] w-full items-center justify-between gap-3 px-3 py-2 text-start offline-park-option aria-pressed:bg-secondary">
              <span className="min-w-0 break-words">{park.name}</span>
              {park.country_code && <span className="shrink-0 text-xs text-ink-muted">{park.country_code}</span>}
            </button>
          </li>)}
        </ul>}
        {pageCount > 1 && <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className="ds-btn ds-btn-secondary" disabled={pageIndex === 0} onClick={() => setPage(pageIndex - 1)}>{text.offlineParksPrevious}</button>
          <p role="status" className="text-sm tabular-nums text-ink-muted">{text.offlineParksPage.replace('{page}', (pageIndex + 1).toLocaleString(language)).replace('{total}', pageCount.toLocaleString(language))}</p>
          <button type="button" className="ds-btn ds-btn-secondary" disabled={pageIndex + 1 >= pageCount} onClick={() => setPage(pageIndex + 1)}>{text.offlineParksNext}</button>
        </div>}
      </>)}
    </section>
  </section>;
}
