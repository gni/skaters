import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { captureSessionGeneration } from '@/shared/api/client';
import { platformLifecycle, getConnectivityHint, useConnectivityHint, subscribeToForegroundRecovery } from '@/shared/platform';
import { useAuth } from '@/features/auth';
import { getActiveMeetupSpots, removeMeetupSpot, setMeetupSpot } from './api';
import type { ActiveMeetupSpot, MeetupSpot } from './api';
import { updateSuccessfulQuery } from './cache';

const EMPTY: ActiveMeetupSpot[] = [];
export type MeetupPoint = [number, number];

export function meetupPinKey(spot: ActiveMeetupSpot): string {
  return `${spot.friend_id}:${spot.owner_id}:${spot.expires_at}`;
}

export function sameMeetupPin(a: ActiveMeetupSpot, b: ActiveMeetupSpot): boolean {
  return meetupPinKey(a) === meetupPinKey(b) && a.latitude === b.latitude && a.longitude === b.longitude &&
    a.skatepark_id === b.skatepark_id && a.skatepark_name === b.skatepark_name;
}

export function matchingMeetupPin(spot: ActiveMeetupSpot, spots: readonly ActiveMeetupSpot[]): ActiveMeetupSpot | undefined {
  const now = Date.now();
  if (Date.parse(spot.expires_at) <= now) return undefined;
  return spots.find(peer => peer.friend_id === spot.friend_id && peer.owner_id !== spot.owner_id &&
    Date.parse(peer.expires_at) > now && peer.latitude === spot.latitude && peer.longitude === spot.longitude);
}

export function useActiveMeetups(userId: number) {
  const client = useQueryClient();
  const { sessionRecovering, sessionRecoveryFailed } = useAuth();
  const key = useMemo(() => accountQueryKey(userId, 'meetups', 'active'), [userId]);
  const [visible, setVisible] = useState(() => !platformLifecycle.isHidden());
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const connectivity = useConnectivityHint();
  const online = connectivity !== 'offline' && !sessionRecovering && !sessionRecoveryFailed;
  const [now, setNow] = useState(Date.now);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getActiveMeetupSpots(userId, signal),
    enabled: visible && online && !busy && !platformLifecycle.isHidden(),
    refetchInterval: () => visible && online && !busy && !pending.current && !platformLifecycle.isHidden() && getConnectivityHint() !== 'offline' ? 25000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
    staleTime: 0,
    retry: false,
    networkMode: 'always',
    gcTime: 0,
  });

  useEffect(() => {
    const update = () => {
      const next = !platformLifecycle.isHidden();
      setVisible(next);
      setNow(Date.now());
      if (!next) {
        void client.cancelQueries({ queryKey: key, exact: true });
        updateSuccessfulQuery<ActiveMeetupSpot[]>(client, key, () => []);
      }
      void client.invalidateQueries({ queryKey: key, exact: true, refetchType: next && !pending.current && getConnectivityHint() !== 'offline' ? 'active' : 'none' });
    };
    const release = platformLifecycle.onVisibilityChange(update);
    if (platformLifecycle.isHidden()) update();
    return release;
  }, [client, key]);

  useEffect(() => {
    if (online) return;
    void client.cancelQueries({ queryKey: key, exact: true });
    updateSuccessfulQuery<ActiveMeetupSpot[]>(client, key, () => []);
    void client.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' });
  }, [client, key, online]);

  useEffect(() => subscribeToForegroundRecovery(reason => {
    setNow(Date.now());
    if (reason !== 'wake' || !online || pending.current) return;
    void client.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false });
  }), [client, key, online]);

  const data = query.isSuccess && online ? query.data : EMPTY;
  const spots = useMemo(() => visible ? data.filter(spot => Date.parse(spot.expires_at) > Math.max(now, Date.now())) : EMPTY, [data, now, visible]);

  useEffect(() => {
    if (!data.length) return;
    const checkSession = captureSessionGeneration();
    const nextExpiry = Math.min(...data.map(spot => Date.parse(spot.expires_at)));
    const timer = window.setTimeout(() => {
      try { checkSession(); } catch { return; }
      const currentTime = Date.now();
      setNow(currentTime);
      updateSuccessfulQuery<ActiveMeetupSpot[]>(client, key, current => current.filter(spot => Date.parse(spot.expires_at) > currentTime));
      for (const friendId of new Set(data.filter(spot => Date.parse(spot.expires_at) <= currentTime).map(spot => spot.friend_id))) {
        updateSuccessfulQuery<MeetupSpot[]>(client, accountQueryKey(userId, 'meetups', 'pair', friendId), current => current.filter(spot => Date.parse(spot.expires_at) > currentTime));
      }
    }, Math.max(0, nextExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [client, data, key, userId]);

  useEffect(() => {
    if (!visible || !spots.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [visible, spots.length]);

  const discardFriend = useCallback(async (friendId: number) => {
    const checkSession = captureSessionGeneration();
    const pairKey = accountQueryKey(userId, 'meetups', 'pair', friendId);
    await Promise.all([
      client.cancelQueries({ queryKey: key, exact: true }),
      client.cancelQueries({ queryKey: pairKey, exact: true }),
    ]);
    checkSession();
    updateSuccessfulQuery<ActiveMeetupSpot[]>(client, key, current => current.filter(spot => spot.friend_id !== friendId));
    updateSuccessfulQuery<MeetupSpot[]>(client, pairKey, () => []);
    await Promise.all([
      client.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' }),
      client.invalidateQueries({ queryKey: pairKey, exact: true, refetchType: 'none' }),
    ]);
    checkSession();
  }, [client, key, userId]);

  const save = useCallback(async (friendId: number, point: MeetupPoint | null, acceptPinExpiresAt?: string): Promise<boolean> => {
    if (pending.current || !online || platformLifecycle.isHidden()) return false;
    pending.current = true;
    setBusy(true);
    const checkSession = captureSessionGeneration();
    try {
      await discardFriend(friendId);
      checkSession();
      if (point === null) await removeMeetupSpot(friendId);
      else await setMeetupSpot(friendId, ...point, acceptPinExpiresAt);
      checkSession();
      await discardFriend(friendId);
      return true;
    } catch (error) {
      checkSession();
      await discardFriend(friendId);
      throw error;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [discardFriend, online]);

  const isCurrent = useCallback((spot: ActiveMeetupSpot) => {
    if (!online || platformLifecycle.isHidden() || getConnectivityHint() === 'offline' || Date.parse(spot.expires_at) <= Date.now()) return false;
    const state = client.getQueryState<ActiveMeetupSpot[]>(key);
    return state?.status === 'success' && state.data?.some(candidate => sameMeetupPin(candidate, spot)) === true;
  }, [client, key, online]);

  const isAgreed = useCallback((spot: ActiveMeetupSpot) => {
    if (!isCurrent(spot)) return false;
    const state = client.getQueryState<ActiveMeetupSpot[]>(key);
    return state?.status === 'success' && Boolean(matchingMeetupPin(spot, state.data ?? EMPTY));
  }, [client, key, isCurrent]);

  const refresh = useCallback(() => {
    if (pending.current || !online || platformLifecycle.isHidden() || getConnectivityHint() === 'offline') return;
    void client.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false });
  }, [client, key, online]);

  return { spots, now, busy, isPending: query.isPending, isError: query.isError, isFetching: query.isFetching, error: query.error, available: visible && online, save, discardFriend, isCurrent, isAgreed, refresh };
}
