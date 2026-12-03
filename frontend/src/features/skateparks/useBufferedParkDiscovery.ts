import { useCallback, useEffect, useRef, useState } from 'react';
import type { ParkBounds, Skatepark } from '@/shared/api/contracts';
import { ApiError, captureSessionGeneration } from '@/shared/api/client';
import { getConnectivityHint, isNativePlatformRuntime, subscribeToForegroundRecovery } from '@/shared/platform';
import { getSkateparks, getRegionalParkClusters, type RegionalParkCluster } from './api';
import { readRecentParkArea, saveRecentParkArea } from './recentParkCache';

const MIN_ZOOM = 9;
const BUFFER_FACTOR = 1.6;
const DEBOUNCE_MS = 300;
const PROGRESS_DELAY_MS = 300;
const RESULT_LIMIT = 500;
const MAX_RETAINED_PARKS = 1500;
const EPSILON = 1e-8;

type Viewport = { bounds: ParkBounds; zoom: number };
type Coverage = Viewport & { limited: boolean };
type DiscoveryError = 'network' | 'rate-limited' | 'other';

export function longitudeSpan(bounds: ParkBounds): number {
  return bounds.east >= bounds.west ? bounds.east - bounds.west : 360 - bounds.west + bounds.east;
}

export function canSearchParkBounds(bounds: ParkBounds): boolean {
  const width = longitudeSpan(bounds);
  const height = bounds.north - bounds.south;
  return [bounds.west, bounds.east, bounds.south, bounds.north].every(Number.isFinite) &&
    Math.abs(bounds.west) <= 180 && Math.abs(bounds.east) <= 180 &&
    Math.abs(bounds.south) <= 90 && Math.abs(bounds.north) <= 90 &&
    width > 0 && width <= 10 && height > 0 && height <= 5;
}

function containsBounds(outer: ParkBounds, inner: ParkBounds): boolean {
  if (inner.south < outer.south - EPSILON || inner.north > outer.north + EPSILON) return false;
  const width = longitudeSpan(outer);
  const innerWidth = longitudeSpan(inner);
  let offset = ((inner.west - outer.west) % 360 + 360) % 360;
  if (offset > 360 - EPSILON) offset = 0;
  return offset + innerWidth <= width + EPSILON;
}

function paddedBounds(bounds: ParkBounds): ParkBounds {
  const width = longitudeSpan(bounds);
  const height = bounds.north - bounds.south;
  const longitudePadding = Math.max(0, (Math.min(width * BUFFER_FACTOR, 10 - EPSILON) - width) / 2);
  const latitudePadding = Math.max(0, (Math.min(height * BUFFER_FACTOR, 5 - EPSILON) - height) / 2);
  const wrap = (longitude: number) => ((longitude + 180) % 360 + 360) % 360 - 180;
  const padded = {
    west: wrap(bounds.west - longitudePadding),
    east: wrap(bounds.east + longitudePadding),
    south: Math.max(-90, bounds.south - latitudePadding),
    north: Math.min(90, bounds.north + latitudePadding),
  };
  return canSearchParkBounds(padded) && containsBounds(padded, bounds) ? padded : bounds;
}

function insideArea(park: Skatepark, bounds: ParkBounds): boolean {
  return park.latitude >= bounds.south && park.latitude <= bounds.north &&
    (bounds.west <= bounds.east
      ? park.longitude >= bounds.west && park.longitude <= bounds.east
      : park.longitude >= bounds.west || park.longitude <= bounds.east);
}

function sameOfficialAttributes(a: Skatepark['official_attributes'], b: Skatepark['official_attributes']): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a) as Array<keyof typeof a>;
  return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key]);
}

function samePark(a: Skatepark, b: Skatepark): boolean {
  return a === b || (
    a.id === b.id && a.name === b.name && a.latitude === b.latitude &&
    a.longitude === b.longitude && a.country_code === b.country_code && a.status === b.status &&
    a.listing_state === b.listing_state && a.data_es_id === b.data_es_id && sameOfficialAttributes(a.official_attributes, b.official_attributes)
  );
}

function mergeParks(previous: Skatepark[], incoming: Skatepark[], retainMissing: (park: Skatepark) => boolean, preferPrevious = false): Skatepark[] {
  const updates = new Map<number, Skatepark>(incoming.map(park => [park.id, park]));
  let retentionBudget = Math.max(0, MAX_RETAINED_PARKS - updates.size);
  const merged: Skatepark[] = [];
  for (const park of previous) {
    const update = updates.get(park.id);
    if (update) {
      merged.push(preferPrevious || samePark(park, update) ? park : update);
      updates.delete(park.id);
    } else if (retentionBudget > 0 && retainMissing(park)) {
      merged.push(park);
      retentionBudget -= 1;
    }
  }
  merged.push(...updates.values());
  return merged.length === previous.length && merged.every((park, index) => park === previous[index]) ? previous : merged;
}

function isNetworkError(error: unknown): boolean {
  return getConnectivityHint() === 'offline' ||
    error instanceof TypeError ||
    (error instanceof ApiError && error.status === 0) ||
    (error instanceof DOMException && error.name === 'NetworkError');
}

export function useBufferedParkDiscovery() {
  const [skateparks, setSkateparks] = useState<Skatepark[]>([]);
  const [regionalClusters, setRegionalClusters] = useState<RegionalParkCluster[]>([]);
  const [regionalOverview, setRegionalOverview] = useState(false);
  const [mapNeedsZoom, setMapNeedsZoom] = useState(false);
  const [parksLoading, setParksLoading] = useState(true);
  const [showDiscoveryProgress, setShowDiscoveryProgress] = useState(false);
  const [discoveryError, setDiscoveryError] = useState<DiscoveryError | null>(null);
  const [usingRecentParkCache, setUsingRecentParkCache] = useState(false);
  const [parkResultLimited, setParkResultLimited] = useState(false);
  const viewport = useRef<Viewport | null>(null);
  const coverage = useRef<Coverage | null>(null);
  const moving = useRef(false);
  const debounceTimer = useRef<number | null>(null);
  const progressTimer = useRef<number | null>(null);
  const active = useRef<{ controller: AbortController; bounds: ParkBounds; regional?: boolean } | null>(null);

  const cancel = useCallback(() => {
    if (debounceTimer.current !== null) window.clearTimeout(debounceTimer.current);
    if (progressTimer.current !== null) window.clearTimeout(progressTimer.current);
    debounceTimer.current = null;
    progressTimer.current = null;
    active.current?.controller.abort();
    active.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const fetchArea = useCallback(async (target: Viewport) => {
    const bounds = paddedBounds(target.bounds);
    const controller = new AbortController();
    const { signal } = controller;
    active.current = { controller, bounds };
    const isCurrent = () => active.current?.controller === controller && !signal.aborted;
    setParksLoading(true);
    setDiscoveryError(null);
    setShowDiscoveryProgress(false);
    progressTimer.current = window.setTimeout(() => {
      progressTimer.current = null;
      if (isCurrent()) setShowDiscoveryProgress(true);
    }, PROGRESS_DELAY_MS);

    const offline = getConnectivityHint() === 'offline';
    try {
      const checkSession = captureSessionGeneration();
      if (offline) throw new Error('Offline park request');
      const incoming = await getSkateparks(bounds, signal);
      signal.throwIfAborted();
      checkSession();
      if (!isCurrent()) return;
      const limited = incoming.length >= RESULT_LIMIT;
      coverage.current = { bounds, zoom: target.zoom, limited };
      setParkResultLimited(limited);
      setSkateparks(previous => mergeParks(previous, incoming, park => limited && insideArea(park, bounds)));
      setUsingRecentParkCache(previous => limited && previous);
      if (!isNativePlatformRuntime()) void saveRecentParkArea(bounds, incoming);
    } catch (error) {
      if (!isCurrent()) return;
      const networkFailure = offline || isNetworkError(error);
      const rateLimited = error instanceof ApiError && (error.status === 429 || (error.status === 503 && error.retryAfterMs !== null));
      setDiscoveryError(networkFailure ? 'network' : rateLimited ? 'rate-limited' : 'other');
      if (progressTimer.current !== null) window.clearTimeout(progressTimer.current);
      progressTimer.current = null;
      setShowDiscoveryProgress(false);
      setParksLoading(false);
      if (networkFailure && !isNativePlatformRuntime()) {
        const cached = await readRecentParkArea(bounds);
        if (isCurrent() && cached.length) {
          setSkateparks(previous => mergeParks(previous, cached, () => true, true));
          setUsingRecentParkCache(true);
        }
      }
    } finally {
      if (isCurrent()) {
        if (progressTimer.current !== null) window.clearTimeout(progressTimer.current);
        progressTimer.current = null;
        active.current = null;
        setShowDiscoveryProgress(false);
        setParksLoading(false);
      }
    }
  }, []);

  const fetchRegionalOverview = useCallback(async (target: Viewport) => {
    if (getConnectivityHint() === 'offline') {
      setParksLoading(false);
      setRegionalOverview(false);
      setMapNeedsZoom(true);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    active.current = { controller, bounds: target.bounds, regional: true };
    const isCurrent = () => active.current?.controller === controller && !signal.aborted;
    setParksLoading(true);
    setDiscoveryError(null);
    progressTimer.current = window.setTimeout(() => {
      progressTimer.current = null;
      if (isCurrent()) setShowDiscoveryProgress(true);
    }, PROGRESS_DELAY_MS);
    try {
      const checkSession = captureSessionGeneration();
      const clusters = await getRegionalParkClusters(target.bounds, Math.max(0, Math.min(8, Math.floor(target.zoom))), signal);
      signal.throwIfAborted();
      checkSession();
      if (!isCurrent()) return;
      setRegionalClusters(clusters);
    } catch (error) {
      if (!isCurrent()) return;
      const rateLimited = error instanceof ApiError && (error.status === 429 || (error.status === 503 && error.retryAfterMs !== null));
      setDiscoveryError(isNetworkError(error) ? 'network' : rateLimited ? 'rate-limited' : 'other');
      setRegionalClusters([]);
    } finally {
      if (isCurrent()) {
        if (progressTimer.current !== null) window.clearTimeout(progressTimer.current);
        progressTimer.current = null;
        active.current = null;
        setParksLoading(false);
        setShowDiscoveryProgress(false);
      }
    }
  }, []);

  const handleMovementStart = useCallback(() => {
    moving.current = true;
    setRegionalClusters([]);
    cancel();
    setShowDiscoveryProgress(false);
    setParksLoading(true);
    setDiscoveryError(null);
  }, [cancel]);

  const handleViewportChange = useCallback((bounds: ParkBounds, zoom: number) => {
    const target = { bounds, zoom };
    viewport.current = target;
    moving.current = false;
    const eligible = zoom >= MIN_ZOOM && canSearchParkBounds(bounds);
    const regional = zoom < MIN_ZOOM && Number.isFinite(zoom) && getConnectivityHint() !== 'offline' && !isNativePlatformRuntime() && [bounds.south, bounds.north, bounds.west, bounds.east].every(Number.isFinite) && bounds.south >= -90 && bounds.north <= 90 && bounds.south < bounds.north && Math.abs(bounds.west) <= 180 && Math.abs(bounds.east) <= 180 && longitudeSpan(bounds) > 0;
    setMapNeedsZoom(!eligible);
    setRegionalOverview(regional);
    setRegionalClusters([]);
    if (eligible && active.current && !active.current.regional && containsBounds(active.current.bounds, bounds)) return;
    cancel();
    setShowDiscoveryProgress(false);
    setDiscoveryError(null);
    if (!eligible) {
      if (regional) {
        setParksLoading(true);
        debounceTimer.current = window.setTimeout(() => {
          debounceTimer.current = null;
          void fetchRegionalOverview(target);
        }, DEBOUNCE_MS);
      } else setParksLoading(false);
      return;
    }
    const loaded = coverage.current;
    const needsMoreDetail = loaded?.limited && zoom > loaded.zoom;
    if (loaded && containsBounds(loaded.bounds, bounds) && !needsMoreDetail) {
      setParksLoading(false);
      return;
    }
    setParksLoading(true);
    debounceTimer.current = window.setTimeout(() => {
      debounceTimer.current = null;
      void fetchArea(target);
    }, DEBOUNCE_MS);
  }, [cancel, fetchArea, fetchRegionalOverview]);

  const retryDiscovery = useCallback(() => {
    const target = viewport.current;
    if (!target || moving.current) return;
    if (target.zoom < MIN_ZOOM) {
      handleViewportChange(target.bounds, target.zoom);
      return;
    }
    if (!canSearchParkBounds(target.bounds)) return;
    cancel();
    void fetchArea(target);
  }, [cancel, fetchArea, handleViewportChange]);

  useEffect(() => subscribeToForegroundRecovery(() => {
    if (getConnectivityHint() === 'offline' || active.current || moving.current) return;
    retryDiscovery();
  }), [retryDiscovery]);

  return { skateparks, regionalClusters, regionalOverview, mapNeedsZoom, parksLoading, showDiscoveryProgress, discoveryError,
    usingRecentParkCache, parkResultLimited, handleMovementStart, handleViewportChange, retryDiscovery };
}
