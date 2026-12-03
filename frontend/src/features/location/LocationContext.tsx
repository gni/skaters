import { getSessionGeneration, prepareLocationSocketBinding, remoteSessionChangedEvent, sessionRecoveryStartedEvent } from '@/shared/api/client';
import { foregroundLocation, getLocationSocketTransport, isNativePlatformRuntime, platformLifecycle, useConnectivityHint } from '@/shared/platform';
import type { LocationSocketConnection } from '@/shared/platform/locationSocket';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '@/features/auth';
import { useCapabilities } from '@/shared/api/CapabilitiesContext';
import { readTimestamp } from '@/shared/api/responseValidation';
import { rememberBroadcast, canResumeBroadcast, forgetBroadcast, discardBroadcastForOtherAccount } from './broadcastResume';

export interface LiveLocation {
  user_id: number;
  latitude: number;
  longitude: number;
  timestamp: string;
}

export type LiveLocationConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting';
export type BroadcastStatus = 'idle' | 'starting' | 'active' | 'paused' | 'permission-denied' | 'position-unavailable' | 'connection-failed' | 'access-granted';
type BroadcastStopReason = 'paused' | 'permission-denied' | 'position-unavailable' | 'connection-failed';

interface LocationContextData {
  liveLocationAvailable: boolean;
  broadcastAvailable: boolean;
  canStartBroadcasting: boolean;
  connectionStatus: LiveLocationConnectionStatus;
  liveLocations: LiveLocation[];
  /** True while an explicit sharing intent is active, including acquisition of the first fix. */
  isBroadcasting: boolean;
  broadcastStatus: BroadcastStatus;
  activeViewerCount: number;
  startBroadcasting: (expectedGrantId?: number, allowMultiple?: boolean) => boolean;
  captureBroadcastStart: () => () => boolean;
  stopBroadcasting: () => void;
}

const LocationContext = createContext<LocationContextData | undefined>(undefined);
const LOCATION_TTL_MS = 30_000;
const MAX_LIVE_LOCATIONS = 2048;
const MAX_LOCATION_REMOVALS = 4096;
const BROADCAST_INTERVAL_MS = 10_000;

function parseLocation(data: unknown): LiveLocation | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  if ('type' in data && data.type === 'location_removed') return null;
  if (!('user_id' in data) || !('latitude' in data) || !('longitude' in data) || !('timestamp' in data)) return null;
  const { user_id, latitude, longitude, timestamp } = data;
  if (typeof user_id !== 'number' || !Number.isSafeInteger(user_id) || user_id <= 0 ||
      typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return null;
  const validTimestamp = readTimestamp(timestamp);
  if (Date.parse(validTimestamp) > Date.now() + LOCATION_TTL_MS) return null;
  return { user_id, latitude, longitude, timestamp: validTimestamp };
}

function parseLocationRemoval(data: unknown): { user_id: number; timestamp: string } | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  if (!('type' in data) || data.type !== 'location_removed' ||
      !('user_id' in data) || typeof data.user_id !== 'number' ||
      !Number.isSafeInteger(data.user_id) || data.user_id <= 0 || !('timestamp' in data)) return null;
  const timestamp = readTimestamp(data.timestamp);
  return { user_id: data.user_id, timestamp: new Date(Math.min(Date.parse(timestamp), Date.now() + LOCATION_TTL_MS)).toISOString() };
}

export function LocationProvider({ children }: { children: ReactNode }) {
  const { user, viewers, viewersUnavailable, sessionCheckFailed, sessionEpoch, isLoading, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const connectivity = useConnectivityHint();
  useEffect(() => {
    if (!isLoading && !sessionCheckFailed && (!user || sessionEpoch !== null)) discardBroadcastForOtherAccount(user?.id);
  }, [user, sessionEpoch, isLoading, sessionCheckFailed]);
  const transport = getLocationSocketTransport();
  const native = isNativePlatformRuntime();
  const [foreground, setForeground] = useState(() => !native || !platformLifecycle.isHidden());
  const [connectionRevision, setConnectionRevision] = useState(0);
  const connectionGeneration = useRef(0);
  const broadcastIntent = useRef(false);
  const liveLocationEnabled = useCapabilities()?.live_location === true && transport !== undefined;
  const [liveLocations, setLiveLocations] = useState<LiveLocation[]>([]);
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const [broadcastStatus, setBroadcastStatus] = useState<BroadcastStatus>('idle');
  const [connectionStatus, setConnectionStatus] = useState<LiveLocationConnectionStatus>('idle');
  const websocketRef = useRef<LocationSocketConnection | null>(null);
  const broadcastGeneration = useRef(0);
  const removedLocationsRef = useRef<Map<number, number>>(new Map());
  const userId = liveLocationEnabled && foreground && connectivity !== 'offline' && !sessionRecovering && !sessionRecoveryFailed && sessionEpoch !== null && !sessionCheckFailed && !user?.is_youth ? user?.id : undefined;
  const activeGrantSignature = JSON.stringify(viewers.map(viewer => [viewer.id, viewer.expires_at]).sort((a, b) => Number(a[0]) - Number(b[0])));
  const accessVerified = userId !== undefined && sessionEpoch === getSessionGeneration() && !viewersUnavailable;
  const currentAccess = useRef({ verified: accessVerified, epoch: sessionEpoch, signature: activeGrantSignature });
  const lastViewerExpiry = viewers.reduce((latest, viewer) => {
    const expiry = Date.parse(viewer.expires_at);
    return Number.isFinite(expiry) ? Math.max(latest, expiry) : latest;
  }, 0);

  const invalidateConnection = useCallback(() => {
    connectionGeneration.current += 1;
    websocketRef.current?.close();
    websocketRef.current = null;
    setConnectionStatus('idle');
    setLiveLocations([]);
    removedLocationsRef.current.clear();
    setConnectionRevision(value => value + 1);
  }, []);

  const stopBroadcast = useCallback((reason: BroadcastStopReason) => {
    const hadIntent = broadcastIntent.current;
    forgetBroadcast();
    broadcastIntent.current = false;
    broadcastGeneration.current += 1;
    setIsBroadcasting(false);
    setBroadcastStatus(reason);
    if (native && hadIntent) invalidateConnection();
  }, [native, invalidateConnection]);

  const stopBroadcasting = useCallback(() => stopBroadcast('paused'), [stopBroadcast]);

  useLayoutEffect(() => {
    const previous = currentAccess.current;
    currentAccess.current = { verified: accessVerified, epoch: sessionEpoch, signature: activeGrantSignature };
    if (!accessVerified && previous.verified) {
      broadcastGeneration.current += 1;
      if (broadcastIntent.current) stopBroadcasting();
    } else if (broadcastIntent.current && broadcastStatus === 'starting' && previous.signature !== activeGrantSignature) {
      stopBroadcasting();
    }
  }, [accessVerified, sessionEpoch, activeGrantSignature, broadcastStatus, stopBroadcasting]);

  useEffect(() => {
    setBroadcastStatus('idle');
  }, [user?.id, sessionEpoch]);

  useEffect(() => {
    const clearRemoteSession = () => {
      stopBroadcasting();
      invalidateConnection();
    };
    window.addEventListener(remoteSessionChangedEvent, clearRemoteSession);
    return () => window.removeEventListener(remoteSessionChangedEvent, clearRemoteSession);
  }, [stopBroadcasting, invalidateConnection]);

  useEffect(() => {
    const suspend = () => {
      // Only a previously dispatched single-grant broadcast can resume automatically.
      if (broadcastIntent.current) setBroadcastStatus('paused');
      broadcastIntent.current = false;
      broadcastGeneration.current += 1;
      setIsBroadcasting(false);
      invalidateConnection();
    };
    window.addEventListener(sessionRecoveryStartedEvent, suspend);
    window.addEventListener('offline', suspend);
    return () => {
      window.removeEventListener(sessionRecoveryStartedEvent, suspend);
      window.removeEventListener('offline', suspend);
    };
  }, [invalidateConnection]);

  useEffect(() => {
    if (!native) return;
    const update = () => {
      const available = !platformLifecycle.isHidden();
      if (!available) {
        if (broadcastIntent.current) setBroadcastStatus('paused');
        forgetBroadcast();
        broadcastIntent.current = false;
        broadcastGeneration.current += 1;
        setIsBroadcasting(false);
        invalidateConnection();
      }
      setForeground(available);
    };
    const release = platformLifecycle.onVisibilityChange(update);
    update();
    return release;
  }, [native, invalidateConnection]);

  useEffect(() => {
    if (broadcastIntent.current) setBroadcastStatus('paused');
    broadcastIntent.current = false;
    setLiveLocations([]);
    setIsBroadcasting(false);
    removedLocationsRef.current.clear();
    broadcastGeneration.current += 1;
    setConnectionStatus('idle');
    if (userId === undefined || !transport || sessionEpoch === null || (native && (!foreground || platformLifecycle.isHidden()))) return;
    setConnectionStatus('connecting');

    let cancelled = false;
    const connectionEpoch = connectionGeneration.current;
    const isCurrent = () => !cancelled && connectionEpoch === connectionGeneration.current &&
      getSessionGeneration() === sessionEpoch && (!native || !platformLifecycle.isHidden());
    let socket: LocationSocketConnection | null = null;
    let retryTimer: number | undefined;
    let retryDelay = 1_000;
    const pruneTimer = window.setInterval(() => {
      const cutoff = Date.now() - LOCATION_TTL_MS;
      setLiveLocations((previous) => previous.some((item) => Date.parse(item.timestamp) < cutoff)
        ? previous.filter((item) => Date.parse(item.timestamp) >= cutoff)
        : previous);
      for (const [removedUserId, removedAt] of removedLocationsRef.current) {
        if (removedAt < cutoff) removedLocationsRef.current.delete(removedUserId);
      }
    }, 1_000);

    function scheduleReconnect() {
      if (!isCurrent()) return;
      setConnectionStatus('reconnecting');
      retryTimer = window.setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
    }

    async function connect() {
      if (!isCurrent() || !transport) return;
      try {
        const binding = await prepareLocationSocketBinding();
        if (!isCurrent()) return;
        if (!binding) {
          scheduleReconnect();
          return;
        }
        socket = transport.open(binding, {
          onOpen: () => {
            if (!isCurrent()) return;
            retryDelay = 1_000;
            setConnectionStatus('connected');
          },
          onMessage: data => {
          if (!isCurrent()) return;
          try {
            const message: unknown = JSON.parse(data);
            const removal = parseLocationRemoval(message);
            if (removal) {
              const removedAt = Date.parse(removal.timestamp);
              const previousRemoval = removedLocationsRef.current.get(removal.user_id) ?? 0;
              const removalCutoff = Math.max(previousRemoval, removedAt);
              if (!removedLocationsRef.current.has(removal.user_id) && removedLocationsRef.current.size >= MAX_LOCATION_REMOVALS) {
                // Do not discard revocations to make room for more messages.
                socket?.close();
                websocketRef.current = null;
                broadcastIntent.current = false;
                broadcastGeneration.current += 1;
                forgetBroadcast();
                setIsBroadcasting(false);
                setBroadcastStatus('connection-failed');
                setLiveLocations([]);
                removedLocationsRef.current.clear();
                retryDelay = 30_000;
                scheduleReconnect();
                return;
              }
              removedLocationsRef.current.set(removal.user_id, removalCutoff);
              setLiveLocations((previous) => previous.filter((item) =>
                item.user_id !== removal.user_id || Date.parse(item.timestamp) > removalCutoff
              ));
              return;
            }

            const location = parseLocation(message);
            if (!location || Date.parse(location.timestamp) < Date.now() - LOCATION_TTL_MS) return;
            const removedAt = removedLocationsRef.current.get(location.user_id);
            if (removedAt !== undefined && Date.parse(location.timestamp) <= removedAt) return;

            setLiveLocations((previous) => {
              const existing = previous.find((item) => item.user_id === location.user_id);
              if (existing && Date.parse(existing.timestamp) > Date.parse(location.timestamp)) return previous;
              if (!existing && previous.length >= MAX_LIVE_LOCATIONS) {
                const fresh = previous.filter(item => Date.parse(item.timestamp) >= Date.now() - LOCATION_TTL_MS);
                return fresh.length >= MAX_LIVE_LOCATIONS ? previous : [...fresh, location];
              }
              return [...previous.filter((item) => item.user_id !== location.user_id), location];
            });
          } catch {
          }
          },
          onClose: () => {
            if (!isCurrent()) return;
            if (broadcastIntent.current) setBroadcastStatus('connection-failed');
            forgetBroadcast();
            broadcastIntent.current = false;
            broadcastGeneration.current += 1;
            setIsBroadcasting(false);
            websocketRef.current = null;
            setLiveLocations([]);
            removedLocationsRef.current.clear();
            scheduleReconnect();
          },
        });
        websocketRef.current = socket;
      } catch {
        if (cancelled) return;
        scheduleReconnect();
      }
    }

    connect();
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(pruneTimer);
      socket?.close();
      if (websocketRef.current === socket) websocketRef.current = null;
    };
  }, [userId, sessionEpoch, transport, native, foreground, connectionRevision]);

  useEffect(() => {
    if (!isBroadcasting) return;
    if (userId === undefined || viewersUnavailable || lastViewerExpiry <= Date.now() || !foregroundLocation.isAvailable()) {
      stopBroadcast(!foregroundLocation.isAvailable() ? 'position-unavailable' : 'paused');
      return;
    }

    let cancelled = false;
    let pending = false;
    let fixDeadline: number | undefined;
    const generation = broadcastGeneration.current;
    const isCurrentBroadcast = () => !cancelled && broadcastIntent.current &&
      generation === broadcastGeneration.current && getSessionGeneration() === sessionEpoch &&
      currentAccess.current.verified && currentAccess.current.epoch === sessionEpoch && currentAccess.current.signature === activeGrantSignature &&
      (!native || !platformLifecycle.isHidden()) && connectivity !== 'offline' && !sessionRecovering;
    const sendLocation = async () => {
      if (!isCurrentBroadcast()) return;
      if (lastViewerExpiry <= Date.now()) {
        stopBroadcasting();
        return;
      }
      const socket = websocketRef.current;
      if (pending) return;
      if (!socket?.isOpen()) {
        stopBroadcast('connection-failed');
        return;
      }
      pending = true;
      if (socket.authorizeBroadcasting) {
        const authorized = await socket.authorizeBroadcasting().catch(() => false);
        if (!isCurrentBroadcast() || websocketRef.current !== socket) {
          pending = false;
          return;
        }
        if (!authorized) {
          pending = false;
          stopBroadcast('connection-failed');
          return;
        }
      }
      if (lastViewerExpiry <= Date.now()) {
        pending = false;
        stopBroadcasting();
        return;
      }
      let settled = false;
      const finish = () => {
        if (settled) return false;
        settled = true;
        pending = false;
        window.clearTimeout(fixDeadline);
        return isCurrentBroadcast();
      };
      fixDeadline = window.setTimeout(() => {
        if (finish()) stopBroadcast('position-unavailable');
      }, BROADCAST_INTERVAL_MS + 1000);
      try {
        foregroundLocation.getCurrentPosition(
          position => {
            if (!finish()) return;
            if (lastViewerExpiry <= Date.now()) {
              stopBroadcasting();
              return;
            }
            const { latitude, longitude } = position.coords;
            if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180 || !Number.isFinite(position.timestamp) || Math.abs(Date.now() - position.timestamp) > LOCATION_TTL_MS) {
              stopBroadcast('position-unavailable');
              return;
            }
            if (socket !== websocketRef.current || !socket.isOpen() || !socket.sendPosition(latitude, longitude)) {
              stopBroadcast('connection-failed');
              return;
            }
            // Dispatch is accepted locally; the transport does not acknowledge viewer delivery.
            if (!native && userId !== undefined && viewers.filter(viewer => Date.parse(viewer.expires_at) > Date.now()).length === 1) {
              rememberBroadcast(userId, viewers);
            } else {
              forgetBroadcast();
            }
            setBroadcastStatus('active');
          },
          error => {
            if (finish()) stopBroadcast(error.code === error.PERMISSION_DENIED ? 'permission-denied' : 'position-unavailable');
          },
          { enableHighAccuracy: true, timeout: BROADCAST_INTERVAL_MS, maximumAge: 0 },
        );
      } catch {
        if (finish()) stopBroadcast('position-unavailable');
      }
    };

    sendLocation();
    const interval = window.setInterval(sendLocation, BROADCAST_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.clearTimeout(fixDeadline);
    };
  }, [isBroadcasting, userId, sessionEpoch, viewers, viewersUnavailable, activeGrantSignature, lastViewerExpiry, native, stopBroadcasting, stopBroadcast, connectionStatus, connectivity, sessionRecovering]);

  const broadcastAvailable = liveLocationEnabled && foregroundLocation.isAvailable();
  const canStartBroadcasting = broadcastAvailable && userId !== undefined &&
    sessionEpoch === getSessionGeneration() && !viewersUnavailable && lastViewerExpiry > Date.now() &&
    connectionStatus === 'connected' && (!native || !platformLifecycle.isHidden());

  useEffect(() => {
    if (native || !canStartBroadcasting || userId === undefined || isBroadcasting || broadcastIntent.current || !navigator.permissions) return;
    if (viewers.filter(viewer => Date.parse(viewer.expires_at) > Date.now()).length !== 1 || !canResumeBroadcast(userId, viewers)) return;
    let cancelled = false;
    const generation = broadcastGeneration.current;
    void navigator.permissions.query({ name: 'geolocation' }).then(permission => {
      if (cancelled || generation !== broadcastGeneration.current || getSessionGeneration() !== sessionEpoch || !currentAccess.current.verified || currentAccess.current.signature !== activeGrantSignature || !websocketRef.current?.isOpen()) return;
      if (permission.state !== 'granted' || viewers.filter(viewer => Date.parse(viewer.expires_at) > Date.now()).length !== 1 || !canResumeBroadcast(userId, viewers)) return;
      broadcastGeneration.current += 1;
      broadcastIntent.current = true;
      setBroadcastStatus('starting');
      setIsBroadcasting(true);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [native, canStartBroadcasting, userId, viewers, activeGrantSignature, isBroadcasting, sessionEpoch]);

  const sessionAvailable = userId !== undefined && sessionEpoch === getSessionGeneration() && (!native || !platformLifecycle.isHidden());

  return (
    <LocationContext.Provider value={{
      liveLocationAvailable: liveLocationEnabled,
      broadcastAvailable,
      canStartBroadcasting,
      connectionStatus: sessionAvailable ? connectionStatus : 'idle',
      liveLocations: sessionAvailable ? liveLocations : [],
      isBroadcasting: sessionAvailable && isBroadcasting,
      broadcastStatus: lastViewerExpiry <= Date.now() || viewersUnavailable ? 'idle' : !sessionAvailable ? 'paused' : broadcastStatus === 'idle' ? 'access-granted' : !isBroadcasting && (broadcastStatus === 'starting' || broadcastStatus === 'active') ? 'paused' : broadcastStatus,
      activeViewerCount: sessionAvailable && !viewersUnavailable ? viewers.filter(viewer => Date.parse(viewer.expires_at) > Date.now()).length : 0,
      captureBroadcastStart: () => {
        const generation = broadcastGeneration.current;
        const deadline = Date.now() + 30_000;
        return () => Date.now() < deadline && generation === broadcastGeneration.current && currentAccess.current.verified && currentAccess.current.epoch === sessionEpoch && sessionEpoch === getSessionGeneration() && (!native || !platformLifecycle.isHidden());
      },
      startBroadcasting: (expectedGrantId, allowMultiple = false) => {
        if (!currentAccess.current.verified || currentAccess.current.epoch !== sessionEpoch || currentAccess.current.signature !== activeGrantSignature) return false;
        const activeGrants = viewers.filter(viewer => Date.parse(viewer.expires_at) > Date.now());
        if (!allowMultiple && activeGrants.length !== 1) return false;
        if (expectedGrantId !== undefined && (activeGrants.length !== 1 || activeGrants[0].id !== expectedGrantId)) return false;
        if (!broadcastIntent.current && canStartBroadcasting && activeGrants.length > 0 && sessionEpoch === getSessionGeneration() && websocketRef.current?.isOpen() && (!native || !platformLifecycle.isHidden())) {
          forgetBroadcast();
          broadcastGeneration.current += 1;
          broadcastIntent.current = true;
          setBroadcastStatus('starting');
          setIsBroadcasting(true);
          return true;
        }
        return false;
      },
      stopBroadcasting,
    }}>
      {children}
    </LocationContext.Provider>
  );
}

export function useLocation(): LocationContextData {
  const context = useContext(LocationContext);
  if (!context) throw new Error('useLocation must be used within a LocationProvider');
  return context;
}
