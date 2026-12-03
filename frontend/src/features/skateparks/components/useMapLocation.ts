import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LatLngExpression, Map as LeafletMap } from 'leaflet';
import { foregroundLocation, isLocationContextTrusted, isNativePlatformRuntime, platformLifecycle } from '@/shared/platform';
import { readNavigationIntent } from '../navigationResume';

type LocationStatus = 'idle' | 'loading' | 'active' | 'following' | 'denied' | 'error';

type Options = {
  map: LeafletMap;
  owner: string;
  scope: string;
  suspended: boolean;
  cameraRevision: number;
  isPlacementActive: () => boolean;
  onPosition: (position: LatLngExpression | null, accuracy: number) => void;
  cameraCenter: (map: LeafletMap, position: LatLngExpression, zoom: number) => LatLngExpression;
};

const PREFERENCE_KEY = 'skaters:map-location-enabled:v1';
const GPS_OPTIONS: PositionOptions = { enableHighAccuracy: true, timeout: 12000, maximumAge: 3000 };

export default function useMapLocation(options: Options) {
  const { map, owner, scope, suspended, cameraRevision } = options;
  const [status, setStatus] = useState<LocationStatus>('idle');
  const requestId = useRef(0);
  const releaseWatch = useRef<(() => void) | null>(null);
  const hasFix = useRef(false);
  const movingCamera = useRef(false);
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });

  const supported = foregroundLocation.isAvailable();
  const trusted = isLocationContextTrusted();

  const cancel = useCallback(() => {
    requestId.current += 1;
    const release = releaseWatch.current;
    releaseWatch.current = null;
    release?.();
  }, []);

  const pause = useCallback(() => {
    cancel();
    setStatus(previous => previous === 'following' || previous === 'loading' ? (hasFix.current ? 'active' : 'idle') : previous);
  }, [cancel]);

  useLayoutEffect(() => {
    cancel();
    hasFix.current = false;
    setStatus('idle');
    latest.current.onPosition(null, 0);
    return cancel;
  }, [scope, cancel]);

  useLayoutEffect(() => { pause(); }, [suspended, cameraRevision, pause]);

  useEffect(() => {
    const onMovement = () => { if (!movingCamera.current) pause(); };
    const unsubscribeVisibility = platformLifecycle.onVisibilityChange(() => {
      if (platformLifecycle.isHidden()) pause();
    });
    const unsubscribePageHide = platformLifecycle.onPageHide(pause);
    map.on('dragstart movestart zoomstart', onMovement);
    return () => {
      map.off('dragstart movestart zoomstart', onMovement);
      unsubscribeVisibility();
      unsubscribePageHide();
      cancel();
    };
  }, [map, pause, cancel]);

  const locate = useCallback((follow: boolean, explicit: boolean) => {
    cancel();
    if (!trusted || !supported) { setStatus('error'); return; }
    if (platformLifecycle.isHidden()) { setStatus(hasFix.current ? 'active' : 'idle'); return; }
    const request = requestId.current;
    let receivedFix = false;
    setStatus('loading');

    const fail = (code?: number) => {
      if (requestId.current !== request) return;
      cancel();
      if (code === 1) {
        hasFix.current = false;
        latest.current.onPosition(null, 0);
      }
      setStatus(code === 1 ? 'denied' : 'error');
    };

    const onPosition: PositionCallback = ({ coords }) => {
      if (requestId.current !== request || platformLifecycle.isHidden()) return;
      if (follow && (latest.current.suspended || latest.current.isPlacementActive())) { pause(); return; }
      if (!Number.isFinite(coords.latitude) || Math.abs(coords.latitude) > 90 ||
          !Number.isFinite(coords.longitude) || Math.abs(coords.longitude) > 180 ||
          !Number.isFinite(coords.accuracy) || coords.accuracy < 0) { fail(); return; }

      const position: [number, number] = [coords.latitude, coords.longitude];
      const firstFix = !hasFix.current;
      hasFix.current = true;
      latest.current.onPosition(position, coords.accuracy);
      setStatus(follow ? 'following' : 'active');

      if (!receivedFix && explicit && !isNativePlatformRuntime()) {
        try { sessionStorage.setItem(PREFERENCE_KEY, owner); } catch { /* Storage may be unavailable. */ }
      }
      // Background location restoration updates the marker only.
      // Do not reload the basemap by moving its camera after startup.
      if (!explicit) {
        receivedFix = true;
        return;
      }
      const zoom = firstFix ? Math.max(map.getZoom(), 15) : map.getZoom();
      const center = latest.current.cameraCenter(map, position, zoom);
      const displacement = map.project(map.getCenter(), zoom).distanceTo(map.project(center, zoom));
      if (!receivedFix || displacement >= 4) {
        movingCamera.current = true;
        try { map.setView(center, zoom, { animate: false }); }
        finally { movingCamera.current = false; }
      }
      receivedFix = true;
    };

    try {
      if (follow) {
        const release = foregroundLocation.watchPosition(onPosition, error => fail(error.code), GPS_OPTIONS);
        if (requestId.current === request) releaseWatch.current = release;
        else release();
      } else {
        foregroundLocation.getCurrentPosition(onPosition, error => fail(error.code), GPS_OPTIONS);
      }
    } catch { fail(); }
  }, [cancel, pause, map, owner, supported, trusted]);

  // Restore only the existing browser preference, without requesting permission automatically.
  useEffect(() => {
    if (isNativePlatformRuntime() || !trusted || !supported || !navigator.permissions) return;
    try {
      if (sessionStorage.getItem(PREFERENCE_KEY) !== owner || readNavigationIntent(owner)) return;
    } catch { return; }
    let cancelled = false;
    const initialRequest = requestId.current;
    const canRestore = () => !cancelled && requestId.current === initialRequest &&
      !latest.current.suspended && !latest.current.isPlacementActive() && !platformLifecycle.isHidden();
    let nextFrame = 0;
    // Give the initial map a paint opportunity before checking location permissions.
    const firstFrame = window.requestAnimationFrame(() => {
      nextFrame = window.requestAnimationFrame(() => {
        if (!canRestore()) return;
        void navigator.permissions.query({ name: 'geolocation' }).then(permission => {
          if (permission.state === 'granted' && canRestore()) locate(false, false);
        }).catch(() => undefined);
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(firstFrame);
      window.cancelAnimationFrame(nextFrame);
    };
  }, [owner, scope, trusted, supported, locate]);

  const toggle = () => {
    if (status === 'loading' || status === 'following') { pause(); return; }
    locate(!latest.current.suspended && !latest.current.isPlacementActive(), true);
  };

  return { status, toggle, supported, trusted };
}
