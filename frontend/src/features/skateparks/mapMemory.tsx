import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { clearOtherMapSessions, navigationOwner, readMapPreferences } from './navigationResume';
import type { LatLng } from 'leaflet';
import type { Skatepark } from '@/shared/api/contracts';
import { useAuth } from '@/features/auth';
import { remoteSessionChangedEvent } from '@/shared/api/client';
import { clearOtherMeetupSessions } from '@/features/meetups';
import type { ParkRoute, ParkRouteMode } from './api';

export interface MapRoute {
  result: ParkRoute;
  destination: Skatepark | null;
  mode: ParkRouteMode;
  meetupFriendId?: number;
  meetupParkName?: string | null;
  manualOrigin?: [number, number];
  returnView?: { center: LatLng; zoom: number };
}

interface MapSessionMemory {
  publicRoute: (MapRoute & { destination: Skatepark; meetupFriendId?: never }) | null;
  viewport: { center: [number, number]; zoom: number } | null;
  mode: ParkRouteMode;
}

const MapMemoryContext = createContext<MapSessionMemory | null>(null);

export function MapMemoryProvider({ children }: { children: ReactNode }) {
  const { user, sessionEpoch, sessionCheckFailed, isLoading } = useAuth();
  const owner = navigationOwner(user?.id);
  useEffect(() => {
    const clearRemoteSession = () => {
      clearOtherMapSessions(navigationOwner());
      clearOtherMeetupSessions();
    };
    window.addEventListener(remoteSessionChangedEvent, clearRemoteSession);
    return () => window.removeEventListener(remoteSessionChangedEvent, clearRemoteSession);
  }, []);
  useEffect(() => {
    if (isLoading || sessionCheckFailed || (user && sessionEpoch === null)) return;
    clearOtherMapSessions(owner);
    clearOtherMeetupSessions(user && !user.is_youth ? user.id : undefined);
  }, [owner, user, sessionEpoch, sessionCheckFailed, isLoading]);
  const scope = user && sessionEpoch !== null && !sessionCheckFailed ? `${user.id}:${sessionEpoch}` : 'unverified';
  // Retain one workspace per verified session without remounting unrelated screens.
  // Restore non-sensitive preferences only. Route geometry and viewport remain in memory.
  const memory = useMemo<MapSessionMemory>(() => ({ publicRoute: null, viewport: null, mode: readMapPreferences(owner).mode }), [scope, owner]);
  return <MapMemoryContext.Provider value={memory}>{children}</MapMemoryContext.Provider>;
}

export function useMapMemory(): MapSessionMemory {
  const memory = useContext(MapMemoryContext);
  if (!memory) throw new Error('MapMemoryProvider is missing');
  return memory;
}
