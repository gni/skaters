import L from 'leaflet';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMap } from 'react-leaflet';
import { useLocale } from '@/shared/i18n/locale';
import { isComposingKey } from '@/shared/utils/keyboard';
import type { OfflineMapBridge } from '@/shared/platform/native/offlineMapBridge';
import type { OfflineMapPackage } from '@/shared/platform/native/offlineMaps';
import NativeMapTiles from './NativeMapTiles';
import OfflinePackageTiles from './OfflinePackageTiles';
import { selectBasemap, useBasemapPreference } from './basemapPreference';

function packageKey(entry: OfflineMapPackage): string {
  return `${entry.id}:${entry.version}:${entry.sha256}`;
}

export default function NativeBasemapSelector({ bridge }: { bridge: OfflineMapBridge }) {
  const map = useMap();
  const { text } = useLocale();
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [installed, setInstalled] = useState<readonly OfflineMapPackage[] | undefined>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const selected = useBasemapPreference();
  const [tileUnavailable, setTileUnavailable] = useState(false);
  const [coverageLimited, setCoverageLimited] = useState(false);
  const [tileRevision, setTileRevision] = useState(0);
  const selectedBounds = useMemo(() => selected ? L.latLngBounds(
    [selected.bounds[1], selected.bounds[0]],
    [selected.bounds[3], selected.bounds[2]],
  ) : null, [selected]);

  useEffect(() => {
    const element = document.createElement('div');
    element.className = 'leaflet-control';
    L.DomEvent.disableClickPropagation(element);
    L.DomEvent.disableScrollPropagation(element);
    const stopKeyboard = (event: KeyboardEvent) => event.stopPropagation();
    element.addEventListener('keydown', stopKeyboard);
    const control = new L.Control({ position: 'topleft' });
    control.onAdd = () => element;
    control.addTo(map);
    setContainer(element);
    return () => {
      element.removeEventListener('keydown', stopKeyboard);
      control.remove();
      L.DomEvent.off(element);
    };
  }, [map]);

  useEffect(() => {
    if (!expanded && !selected) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    void bridge.installed().then(result => {
      if (!cancelled) setInstalled(result.packages);
    }).catch(() => {
      if (!cancelled) { setInstalled(undefined); setFailed(true); }
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [bridge, expanded, revision, selected]);

  useEffect(() => {
    setTileUnavailable(false);
  }, [selected]);

  useEffect(() => {
    if (!selected || !selectedBounds) {
      setCoverageLimited(false);
      return;
    }
    const checkCoverage = () => {
      setCoverageLimited(map.getZoom() < selected.minZoom || !selectedBounds.contains(map.getBounds()));
    };
    checkCoverage();
    map.on('moveend zoomend resize', checkCoverage);
    return () => { map.off('moveend zoomend resize', checkCoverage); };
  }, [map, selected, selectedBounds]);

  const onTileUnavailable = useCallback(() => setTileUnavailable(true), []);
  const selectedKey = selected ? packageKey(selected) : null;
  const selectedMissing = !loading && !failed && selectedKey !== null && installed !== undefined &&
    !installed.some(entry => packageKey(entry) === selectedKey);

  function choose(entry: OfflineMapPackage | null) {
    selectBasemap(entry);
    setTileRevision(value => value + 1);
    setTileUnavailable(false);
    if (entry) {
      const bounds = L.latLngBounds([entry.bounds[1], entry.bounds[0]], [entry.bounds[3], entry.bounds[2]]);
      if (!bounds.contains(map.getCenter()) || map.getZoom() < entry.minZoom) {
        const fittedZoom = map.getBoundsZoom(bounds, false, L.point(32, 32));
        const zoom = Math.max(entry.minZoom, Math.min(entry.maxZoom, fittedZoom));
        map.setView(bounds.getCenter(), zoom, { animate: false });
      }
    }
    closePanel();
  }

  function closePanel() {
    setExpanded(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function toggle() {
    if (!expanded) {
      setFailed(false);
      setLoading(true);
    }
    setExpanded(value => !value);
  }

  function refresh() {
    setFailed(false);
    setLoading(true);
    setRevision(value => value + 1);
  }

  function focusRegion() {
    if (!selected || !selectedBounds) return;
    const fittedZoom = map.getBoundsZoom(selectedBounds, false, L.point(32, 32));
    const zoom = Math.max(selected.minZoom, Math.min(selected.maxZoom, fittedZoom));
    map.setView(selectedBounds.getCenter(), zoom, { animate: false });
    if (expanded) closePanel();
  }

  function retryTiles() {
    setTileUnavailable(false);
    setTileRevision(value => value + 1);
  }

  const sourceLabel = selected ? `${text.mapTilesDownloaded}: ${selected.name}` : text.mapTilesOnline;

  return <>
    {selected ? <OfflinePackageTiles
      key={`${selectedKey}:${tileRevision}`}
      bridge={bridge}
      entry={selected}
      onTileUnavailable={onTileUnavailable}
    /> : <NativeMapTiles />}
    {container && createPortal(
      <div className="ds-offline-basemap w-max max-w-[min(14rem,50vw)] rounded-xl border border-border bg-surface text-ink shadow-sm" onKeyDown={event => {
        if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
        if (event.key === 'Escape' && expanded) {
          event.preventDefault();
          event.stopPropagation();
          closePanel();
        }
      }}>
        <button ref={triggerRef} type="button" className="ds-btn ds-btn-secondary w-full justify-start text-left"
          aria-expanded={expanded} aria-controls={panelId} onClick={toggle}>
          <span className="min-w-0 truncate" title={sourceLabel}>{sourceLabel}</span>
        </button>
        {selected && (tileUnavailable || selectedMissing || coverageLimited || failed) && <div className="space-y-1 px-2 py-1">
          <p role="status" className="text-xs text-ink-muted">{failed ? text.offlineMapsStorageFailed : selectedMissing || tileUnavailable ? text.offlineMapsTileUnavailable : text.mapTilesCoverageLimited}</p>
          {(selectedMissing || failed) && <button type="button" className="ds-btn ds-btn-secondary w-full" onClick={() => setExpanded(true)}>{text.mapTileSource}</button>}
          {coverageLimited && <button type="button" className="ds-btn ds-btn-secondary w-full" onClick={focusRegion}>{text.mapTilesFocusRegion}</button>}
          {tileUnavailable && !selectedMissing && <button type="button" className="ds-btn ds-btn-ghost w-full" onClick={retryTiles}>{text.mapTilesRetryLocal}</button>}
        </div>}
        <div id={panelId} hidden={!expanded} className="max-h-[36dvh] space-y-2 overflow-auto overscroll-contain border-t border-border p-2">
          <p className="text-xs font-medium">{text.mapTileSource}</p>
          <button type="button" className="ds-btn ds-btn-secondary w-full" aria-pressed={selected === null} onClick={() => choose(null)}>{text.mapTilesOnline}</button>
          <p className="text-xs leading-relaxed text-ink-muted">{text.mapTilesLocalCoverage}</p>
          <p className="text-xs text-ink-muted">{text.mapTilesSessionPreference}</p>
          {selected && <button type="button" className="ds-btn ds-btn-secondary w-full" onClick={focusRegion}>{text.mapTilesFocusRegion}</button>}
          {loading && <p role="status" className="text-xs text-ink-muted">{text.offlineMapsChecking}</p>}
          {failed && <p role="alert" className="text-xs text-danger">{text.offlineMapsStorageFailed}</p>}
          {!loading && !failed && installed?.length === 0 && <p className="text-xs text-ink-muted">{text.offlineMapsEmpty}</p>}
          {!failed && installed?.map(entry => <button key={packageKey(entry)} type="button" disabled={loading}
            className="ds-btn ds-btn-secondary w-full justify-start text-left"
            aria-pressed={packageKey(entry) === selectedKey}
            onClick={() => choose(entry)}>
            <span className="min-w-0 wrap-break-word">{entry.name} · v{entry.version}</span>
          </button>)}
          <button type="button" className="ds-btn ds-btn-ghost w-full" disabled={loading} onClick={refresh}>{text.mapTilesRefreshInstalled}</button>
        </div>
      </div>, container,
    )}
  </>;
}
