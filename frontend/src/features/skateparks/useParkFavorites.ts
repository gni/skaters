import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { captureSessionGeneration } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import type { Skatepark } from '@/shared/api/contracts';
import type { LocalSkateState } from './localSkateState';
import * as api from './api';

export function useParkFavorites(favoriteUserId: number | undefined, selectedPark: Skatepark | null, personalParks: LocalSkateState['parks'], setSaved: (park: Skatepark, saved: boolean) => boolean, authorized: boolean) {
  const queryClient = useQueryClient();
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [optimisticFavorite, setOptimisticFavorite] = useState<{ userId: number; parkId: number; saved: boolean } | null>(null);
  const favoritePending = useRef(false);
  const [favoriteErrorPark, setFavoriteErrorPark] = useState<number | null>(null);
  const favoritesKey = accountQueryKey(favoriteUserId ?? 0, 'skateparks', 'favorites');
  const favoritesQuery = useInfiniteQuery({
    queryKey: favoritesKey,
    queryFn: ({ pageParam, signal }) => api.getFavoriteParks(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextAfter ?? undefined,
    enabled: authorized && favoriteUserId !== undefined && favoritesOpen,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const favoritesData = readableQueryData(favoritesQuery.data, favoritesQuery.error, authorized);
  const favoritesLoadFailed = authorized && favoriteUserId !== undefined && favoritesQuery.isError && favoritesData === undefined;
  const favoritesLoading = authorized && favoriteUserId !== undefined && favoritesData === undefined && favoritesQuery.isFetching;
  const favoritesStale = favoritesData !== undefined && favoritesQuery.isError;
  const favorites = useMemo(() => {
    if (!favoritesOpen) return [];
    const parks = new globalThis.Map<number, Skatepark>();
    for (const entry of Object.values(personalParks)) {
      if (entry.saved) parks.set(entry.park.id, entry.park);
    }
    if (favoriteUserId !== undefined) {
      for (const page of favoritesData?.pages ?? []) {
        for (const park of page.items) parks.set(park.id, park);
      }
    }
    return [...parks.values()];
  }, [favoritesOpen, personalParks, favoriteUserId, favoritesData]);
  const nextFavoriteAfter = favoritesData?.pages.at(-1)?.nextAfter ?? null;
  const favoriteMoreStatus = favoritesQuery.isFetchingNextPage ? 'loading' : favoritesQuery.isFetchNextPageError ? 'error' : 'idle';
  const favoriteParkId = selectedPark?.status === 'verified' ? selectedPark.id : null;
  const favoriteLookupQuery = useQuery({
    queryKey: accountQueryKey(favoriteUserId ?? 0, 'skateparks', 'activity', 'favorite', favoriteParkId),
    queryFn: async ({ signal }) => {
      if (favoriteParkId === null) throw new Error('No park selected');
      const activity = await api.getParkActivity([favoriteParkId], signal);
      return activity.favorite_ids.includes(favoriteParkId);
    },
    enabled: authorized && favoriteUserId !== undefined && favoriteParkId !== null && !favoriteBusy,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const locallySaved = favoriteParkId !== null && personalParks[favoriteParkId]?.saved === true;
  const selectedFavorite = !authorized ? null : optimisticFavorite && optimisticFavorite.userId === favoriteUserId && optimisticFavorite.parkId === favoriteParkId
    ? optimisticFavorite
    : favoriteParkId === null || favoriteBusy
      ? null
      : favoriteUserId === undefined
        ? { userId: undefined, parkId: favoriteParkId, saved: locallySaved }
        : favoriteLookupQuery.isFetching
          ? null
          : favoriteLookupQuery.isError
            ? { userId: favoriteUserId, parkId: favoriteParkId, saved: null }
            : favoriteLookupQuery.isSuccess
              ? { userId: favoriteUserId, parkId: favoriteParkId, saved: favoriteLookupQuery.data || locallySaved }
              : null;

  useEffect(() => {
    if (favoriteUserId === undefined || favoritesOpen) return;
    // Release accumulated server pages when the directory closes, not while browsing it.
    void queryClient.resetQueries({ queryKey: accountQueryKey(favoriteUserId, 'skateparks', 'favorites'), exact: true });
  }, [favoriteUserId, favoritesOpen, queryClient]);

  async function loadMoreFavorites() {
    if (!authorized || !favoritesData || !favoritesOpen || !favoritesQuery.hasNextPage || favoritesQuery.isFetching) return;
    await favoritesQuery.fetchNextPage({ cancelRefetch: false });
  }

  async function toggleFavorite(park: Skatepark) {
    if (!selectedFavorite || selectedFavorite.parkId !== park.id || selectedFavorite.saved === null ||
        favoritePending.current || park.status !== 'verified') return;
    const removing = selectedFavorite.saved;
    setFavoriteErrorPark(null);
    if (favoriteUserId === undefined || (removing && favoriteLookupQuery.data === false)) {
      if (!setSaved(park, !removing)) setFavoriteErrorPark(park.id);
      return;
    }
    favoritePending.current = true;
    setOptimisticFavorite({ userId: favoriteUserId, parkId: park.id, saved: !removing });
    setFavoriteBusy(true);
    setFavoriteErrorPark(null);
    try {
      const checkSession = captureSessionGeneration();
      const activityKey = accountQueryKey(favoriteUserId, 'skateparks', 'activity');
      await Promise.all([
        queryClient.cancelQueries({ queryKey: favoritesKey, exact: true }),
        queryClient.cancelQueries({ queryKey: activityKey }),
      ]);
      checkSession();
      if (removing) await api.removeFavoritePark(park.id);
      else await api.saveFavoritePark(park.id);
      checkSession();
      if (removing && !setSaved(park, false)) setFavoriteErrorPark(park.id);
      queryClient.setQueryData<boolean>(accountQueryKey(favoriteUserId, 'skateparks', 'activity', 'favorite', park.id), !removing);
      queryClient.setQueriesData<{ counts: Record<number, number>; favoriteIds: number[] }>({
        queryKey: activityKey,
        predicate: query => {
          const ids = query.queryKey.at(-1);
          return Array.isArray(ids) && ids.includes(park.id);
        },
      }, previous => previous ? {
        ...previous,
        favoriteIds: removing
          ? previous.favoriteIds.filter(id => id !== park.id)
          : [...new Set([...previous.favoriteIds, park.id])],
      } : previous);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: favoritesKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: activityKey }),
      ]);
    } catch {
      setFavoriteErrorPark(park.id);
    } finally {
      favoritePending.current = false;
      setOptimisticFavorite(null);
      setFavoriteBusy(false);
    }
  }

  return {
    favoritesOpen, setFavoritesOpen, favorites, favoritesQuery,
    favoritesLoadFailed, favoritesLoading, favoritesStale, favoritesData, nextFavoriteAfter, favoriteMoreStatus,
    favoriteBusy, favoriteErrorPark, selectedFavorite, favoriteLookupQuery,
    loadMoreFavorites, toggleFavorite,
  };
}
