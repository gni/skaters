import { useLocation, useNavigate } from 'react-router-dom';
import { StarIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { formatParkName } from '../formatParkName';
import { parseParkLink } from '../parkLink';
import { mergeParkSearchResults } from '../parkSearchResults';

import { useEffect, useLayoutEffect, useState, useMemo, useRef, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParkFavorites } from '../useParkFavorites';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { accountDeletionRevision } from '@/shared/privacy/accountDeletion';
import { ApiError, captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { useDelayedLoading } from '@/shared/ui/useDelayedLoading';
import { isComposingKey } from '@/shared/utils/keyboard';
import { foregroundLocation, isLocationContextTrusted, useConnectivityHint } from '@/shared/platform';
import { useChunkReloadBlocker } from '@/shared/platform/chunkRecovery';
import { isMapDesktop, subscribeToMapDesktop, supportsMapHover } from '../mapViewport';
import useMapPanelIsolation from '../components/useMapPanelIsolation';
import { NativeBackPriority, useNativeBackHandler } from '@/shared/platform/native/back';
import CountrySelect from '../components/CountrySelect';
import Map from '../components/Map';
import { useAuth } from '@/features/auth';
import * as api from '../api';
import { getGuardianPairings, shareGuardianCheckIn } from '@/features/guardians';
import { Skatepark, SkateparkCreate, ParkBounds } from '@/shared/api/contracts';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog as Dialog } from '@/shared/ui/PlatformDialog';
import { SearchField } from '@/shared/ui/SearchField';
import { ConfirmationDialog } from '@/shared/ui/ConfirmationDialog';
import { refreshCheckInQueries } from '../checkInQueries';
import { FeatureErrorBoundary } from '@/shared/ui/FeatureErrorBoundary';
import { ChevronRightIcon, ChevronUpIcon, ChevronDownIcon, MapIcon, MapPinIcon, PlusIcon, XMarkIcon } from '@heroicons/react/24/outline';

import type { NominatimResult } from '../geocoding';
import { useParkAddressSearch } from '../useParkAddressSearch';
import { useParkSheetGesture } from '../components/useParkSheetGesture';
import { readParkDraft, saveParkDraft } from '../parkDraft';
import { canSearchParkBounds, useBufferedParkDiscovery } from '../useBufferedParkDiscovery';
import { useLocalSkateState } from '../localSkateState';
import { useParkSession } from '../useParkSession';
import { useSpotDNA } from '../useSpotDNA';
import { hasSpotDNA, INTENT_FILTERS, type SpotDNA, type IntentFilter } from '../spotDNA';
import { useParkFilters } from '../useParkFilters';
import { navigationOwner, readMapPreferences, rememberMapPreferences, rememberPublicPark } from '../navigationResume';
import ParkQuickFilters, { ParkActiveFilters } from '../components/ParkQuickFilters';
import SpotDNAEditor from '../components/SpotDNAEditor';
import SessionPlanner from '../components/SessionPlanner';
import ParkPersonalActions from '../components/ParkPersonalActions';

const PARK_DUPLICATE_RADIUS = 75;

function nearbyParkBounds(coords: { lat: number; lng: number }): ParkBounds {
  const latitudeDelta = 100 / 111195;
  const longitudeDelta = Math.min(179, latitudeDelta / Math.max(0.000001, Math.cos(coords.lat * Math.PI / 180)));
  const wrap = (longitude: number) => ((longitude + 540) % 360) - 180;
  return {
    south: Math.max(-90, coords.lat - latitudeDelta),
    north: Math.min(90, coords.lat + latitudeDelta),
    west: wrap(coords.lng - longitudeDelta),
    east: wrap(coords.lng + longitudeDelta),
  };
}

function parkDistanceMeters(coords: { lat: number; lng: number }, park: Skatepark): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latitude = radians(park.latitude - coords.lat);
  const longitude = radians(park.longitude - coords.lng);
  const a = Math.sin(latitude / 2) ** 2 + Math.cos(radians(coords.lat)) * Math.cos(radians(park.latitude)) * Math.sin(longitude / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, a))));
}

type CheckInMessage = (text: ReturnType<typeof useLocale>['text']) => string;

type CheckInFlow =
  | { step: 'confirm' | 'locating' | 'checking'; park: Skatepark }
  | { step: 'offer' | 'sharing'; guardianId: number; username: string; checkInId: number; parkName: string }
  | { step: 'done'; message: CheckInMessage; removed?: boolean }
  | { step: 'error'; message: CheckInMessage; retryPark?: Skatepark };

export default function HomePage() {
  const { user, sessionCheckFailed, sessionEpoch } = useAuth();
  if (sessionCheckFailed) return null;
  return <MapWorkspace key={user ? `${user.id}:${sessionEpoch}` : 'guest'} />;
}

function MapWorkspace() {
  const { language, text } = useLocale();
  const queryClient = useQueryClient();
  const { user, refreshUser, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const accountAuthorized = user !== null && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
  const deletionRevision = useRef(user ? accountDeletionRevision(user.id) : 0);
  const preferenceOwner = navigationOwner(user?.id);
  const [initialPreferences] = useState(() => readMapPreferences(preferenceOwner));
  const [parkSelectionCache, setParkSelectionCache] = useState<ReadonlyMap<number, Skatepark>>(() => new globalThis.Map());
  const [mapRouteActive, setMapRouteActive] = useState(false);
  const [hoveredParkId, setHoveredParkId] = useState<number | null>(null);
  const parkListScroller = useRef<HTMLDivElement>(null);
  const parkListRestore = useRef<{ scrollTop: number | null; trigger: HTMLElement | null; rowId: number | null } | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const hasParkLink = new URLSearchParams(location.search).has('park');
  const requestedParkId = parseParkLink(location.search);
  const connectivity = useConnectivityHint();
  const showParkList = location.state?.mobileParkList === true;
  const wide = useSyncExternalStore(subscribeToMapDesktop, isMapDesktop);
  useMapPanelIsolation(wide);
  const [desktopDirectoryCollapsed, setDesktopDirectoryCollapsed] = useState(initialPreferences.desktopDirectoryCollapsed);
  const desktopDirectoryScrollTop = useRef(0);
  const pendingSearchFocus = useRef(false);
  const [sheetSnap, setSheetSnap] = useState<'half' | 'full'>('half');
  const [selectedSheetSnap, setSelectedSheetSnap] = useState<'peek' | 'half' | 'full'>('half');
  const [mobileInspectorHost, setMobileInspectorHost] = useState<HTMLDivElement | null>(null);
  const mobileInspectorScroller = useRef<HTMLDivElement>(null);
  const parkListClosing = useRef(false);

  useEffect(() => {
    if (!showParkList) setSheetSnap('half');
  }, [showParkList]);

  useEffect(() => { parkListClosing.current = false; }, [location.key]);

  function closeParkList() {
    if (!showParkList || parkListClosing.current) return;
    parkListClosing.current = true;
    if (!wide && document.activeElement?.closest('.ds-park-directory')) {
      listToggle.current?.focus({ preventScroll: true });
    }

    if (location.state?.mobileParkListOpenedSearch === location.search) {
      void navigate(-1);
      return;
    }

    void navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, {
      replace: true,
      state: { ...location.state, mobileParkList: false, mobileParkListOpenedSearch: undefined },
      preventScrollReset: true,
    });
  }

  useNativeBackHandler(showParkList, () => {
    if (isMapDesktop()) return false;
    closeParkList();
    return true;
  }, NativeBackPriority.screen);

  function toggleParkList() {
    if (showParkList) {
      closeParkList();
      return;
    }
    void navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, {
      state: { ...location.state, mobileParkList: true, mobileParkListOpenedSearch: location.search },
      preventScrollReset: true,
    });
  }
  const listToggle = useRef<HTMLButtonElement>(null);
  const previousListOpen = useRef(showParkList);
  useLayoutEffect(() => {
    const closed = previousListOpen.current && !showParkList;
    previousListOpen.current = showParkList;
    if (closed && !wide && requestedParkId === null && document.activeElement === document.body) {
      listToggle.current?.focus({ preventScroll: true });
    }
  }, [showParkList, wide, requestedParkId]);

  function setSheetPosition(position: 'peek' | 'half' | 'full') {
    if (selectedPark && !wide && !mapRouteActive) {
      if (position === 'peek' && mobileInspectorScroller.current?.contains(document.activeElement)) {
        listToggle.current?.focus({ preventScroll: true });
      }
      setSelectedSheetSnap(position);
      return;
    }
    if (position === 'peek') {
      closeParkList();
      return;
    }
    setSheetSnap(position);
    if (!showParkList) toggleParkList();
  }

  function stepSheet(direction: -1 | 1) {
    const positions = ['peek', 'half', 'full'] as const;
    const current = selectedPark && !wide && !mapRouteActive ? selectedSheetSnap : showParkList ? sheetSnap : 'peek';
    const index = Math.max(0, Math.min(2, positions.indexOf(current) + direction));
    setSheetPosition(positions[index]);
  }
  // Free-form search can contain personal information. Keep it in the account-keyed workspace, not the URL.
  const [parkQuery, setParkQuery] = useState('');
  const viewParams = new URLSearchParams(location.search);
  useLayoutEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has('parkQuery')) return;
    params.delete('parkQuery');
    const search = params.toString();
    void navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash }, {
      replace: true,
      state: location.state,
      preventScrollReset: true,
    });
  }, [location, navigate]);
  const { skateparks, regionalClusters, regionalOverview, mapNeedsZoom, parksLoading, showDiscoveryProgress, discoveryError,
    usingRecentParkCache, parkResultLimited, handleMovementStart, handleViewportChange, retryDiscovery } = useBufferedParkDiscovery();
  const showParkSkeleton = useDelayedLoading(parksLoading && skateparks.length === 0 && !mapNeedsZoom && !discoveryError);
  const localSkate = useLocalSkateState(user?.id);
  const spotDNA = useSpotDNA(user?.id);
  const [personalFilters, setPersonalFilters] = useState<IntentFilter[]>(() => initialPreferences.intentFilters.filter(filter => filter === 'saved' || filter === 'skated'));
  const publicFilterParam = viewParams.get('filters');
  const publicFilters = useMemo(() => {
    const requested = publicFilterParam === null ? initialPreferences.intentFilters : publicFilterParam.slice(0, 256).split(',');
    return INTENT_FILTERS.filter(filter => filter !== 'saved' && filter !== 'skated' && requested.includes(filter));
  }, [publicFilterParam, initialPreferences]);
  const intentFilters = useMemo(() => [...publicFilters, ...personalFilters], [publicFilters, personalFilters]);
  const [prioritizeIndoor, setPrioritizeIndoor] = useState(false);
  useEffect(() => {
    rememberMapPreferences(preferenceOwner, { intentFilters, desktopDirectoryCollapsed });
  }, [preferenceOwner, intentFilters, desktopDirectoryCollapsed]);
  function setIntentFilters(next: IntentFilter[]) {
    const personal = next.filter(filter => filter === 'saved' || filter === 'skated');
    const publicSelection = INTENT_FILTERS.filter(filter => filter !== 'saved' && filter !== 'skated' && next.includes(filter));
    setPersonalFilters(personal);
    if (publicSelection.join(',') === publicFilters.join(',')) return;
    const params = new URLSearchParams(location.search);
    params.delete('parkQuery');
    // An empty value explicitly overrides remembered public filters.
    params.set('filters', publicSelection.join(','));
    void navigate({ pathname: location.pathname, search: `?${params.toString()}`, hash: location.hash }, {
      replace: true,
      state: location.state,
      preventScrollReset: true,
    });
  }
  function toggleIntent(filter: IntentFilter) {
    setIntentFilters(intentFilters.includes(filter) ? intentFilters.filter(item => item !== filter) : [...intentFilters, filter]);
  }
  const { sessionOpen, setSessionOpen, sessionStops, updateSession, reorderSession, sessionLocal, pendingSession, acceptIncomingSession, declineIncomingSession } = useParkSession(skateparks, localSkate);
  useChunkReloadBlocker(pendingSession !== null);
  const journalPark: Skatepark | null = user && location.state?.journalAccountId === user.id && location.state?.journalPark?.id === requestedParkId ? location.state.journalPark : null;
  const localSelectedPark = requestedParkId === null ? null : parkSelectionCache.get(requestedParkId) ?? skateparks.find(park => park.id === requestedParkId) ?? journalPark;
  const linkedParkQuery = useQuery({
    queryKey: ['public', 'skateparks', 'detail', requestedParkId],
    queryFn: ({ signal }) => api.getSkatepark(requestedParkId!, signal),
    enabled: requestedParkId !== null && localSelectedPark === null && connectivity !== 'offline',
    staleTime: 60_000,
    gcTime: 300_000,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  });
  const linkedParkMissing = linkedParkQuery.error instanceof ApiError && linkedParkQuery.error.status === 404;
  const selectedPark = requestedParkId === null || linkedParkMissing ? null : linkedParkQuery.data ?? localSelectedPark ?? null;
  const selectedParkId = selectedPark?.id ?? null;
  const unresolvedParkLink = hasParkLink && selectedPark === null;
  const parkLinkMessage = requestedParkId === null ? text.parkLinkInvalid
    : linkedParkMissing ? text.parkLinkNotFound
      : connectivity === 'offline' ? text.parkLinkOffline
        : linkedParkQuery.isError ? rateLimitedErrorMessage(linkedParkQuery.error, text.parkLinkFailed)
          : text.parkLinkLoading;

  function rememberSelectedPark(park: Skatepark) {
    setParkSelectionCache(previous => {
      if (previous.get(park.id) === park) return previous;
      const next = new globalThis.Map(previous);
      next.delete(park.id);
      next.set(park.id, park);
      if (next.size > 100) {
        const oldest = next.keys().next();
        if (!oldest.done) next.delete(oldest.value);
      }
      return next;
    });
  }

  useEffect(() => {
    if (selectedPark) rememberSelectedPark(selectedPark);
  }, [selectedPark]);

  function closeParkSelection(collapseDirectory = false) {
    if (collapseDirectory && wide) setDesktopDirectoryCollapsed(true);
    if (!hasParkLink) {
      if (collapseDirectory) closeParkList();
      return;
    }
    const params = new URLSearchParams(location.search);
    params.delete('park');
    const query = params.toString();
    if (!collapseDirectory && location.state?.parkSelectionFromQuery === query) {
      void navigate(-1);
      return;
    }
    void navigate({ pathname: location.pathname, search: query ? `?${query}` : '', hash: location.hash }, {
      replace: true,
      state: {
        ...location.state,
        parkSelectionFromQuery: undefined,
        ...(collapseDirectory ? { mobileParkList: false, mobileParkListOpenedSearch: undefined } : {}),
      },
      preventScrollReset: true,
    });
  }

  function selectPark(park: Skatepark | null, trigger?: HTMLElement) {
    if (!park) { closeParkSelection(); return; }
    rememberPublicPark(preferenceOwner, park);
    if (!wide) setSelectedSheetSnap('half');
    if (requestedParkId !== park.id) {
      if (mobileInspectorScroller.current) mobileInspectorScroller.current.scrollTop = 0;
    }
    if (requestedParkId === null) {
      const list = parkListScroller.current;
      if (wide && list && list.clientHeight > 0) desktopDirectoryScrollTop.current = list.scrollTop;
      const active = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      parkListRestore.current = {
        scrollTop: list && list.clientHeight > 0 ? list.scrollTop : null,
        trigger: active?.closest('[role="dialog"]') ? null : active,
        rowId: active && list?.contains(active) ? park.id : null,
      };
    }
    rememberSelectedPark(park);
    if (requestedParkId === park.id) return;
    const params = new URLSearchParams(location.search);
    params.delete('park');
    const previousQuery = params.toString();
    params.set('park', String(park.id));
    void navigate({ pathname: location.pathname, search: `?${params.toString()}`, hash: location.hash }, {
      replace: hasParkLink,
      state: {
        ...location.state,
        parkSelectionFromQuery: !hasParkLink ? previousQuery : location.state?.parkSelectionFromQuery,
      },
      preventScrollReset: true,
    });
  }

  useNativeBackHandler(hasParkLink, () => {
    closeParkSelection();
    return true;
  }, NativeBackPriority.overlay);
  const parkError = discoveryError === 'rate-limited' ? 'rateLimitReached' as const : discoveryError ? 'homeParkLoadFailed' as const : '';
  const [isAddParkModalOpen, setIsAddParkModalOpen] = useState(false);
  const [initialParkDraft] = useState(() => readParkDraft(user?.id));
  const [newParkCoords, setNewParkCoords] = useState(initialParkDraft.coords);
  const [newParkName, setNewParkName] = useState(initialParkDraft.name);
  const parkWebsiteInput = useRef<HTMLInputElement>(null);
  const [newParkCountry, setNewParkCountry] = useState(initialParkDraft.country);
  const [newParkDNA, setNewParkDNA] = useState<SpotDNA>(initialParkDraft.dna ?? {});
  const [parkDraftStorageFailed, setParkDraftStorageFailed] = useState(false);
  const draftUserId = user?.id;

  useEffect(() => {
    if (draftUserId === undefined || accountDeletionRevision(draftUserId) !== deletionRevision.current) return;
    setParkDraftStorageFailed(!saveParkDraft(draftUserId, { name: newParkName, country: newParkCountry, coords: newParkCoords, dna: newParkDNA }));
  }, [draftUserId, newParkName, newParkCountry, newParkCoords, newParkDNA]);
  const [pickingPark, setPickingPark] = useState(false);
  useNativeBackHandler(pickingPark, () => {
    toggleParkPicking();
    return true;
  }, NativeBackPriority.overlay);
  const [submittingPark, setSubmittingPark] = useState(false);
  const parkSubmissionPending = useRef(false);
  useChunkReloadBlocker(isAddParkModalOpen || pickingPark || submittingPark || Boolean(newParkName || newParkCountry || newParkCoords || hasSpotDNA(newParkDNA)));
  const [submissionError, setSubmissionError] = useState<{ detail: string } | 'homeInvalidParkLocation' | 'homeParkSubmitFailed' | null>(null);
  const [submissionNotice, setSubmissionNotice] = useState<'' | 'homeParkSubmitted'>('');
  const [isAddressModalOpen, setIsAddressModalOpen] = useState(false);
  const [departureSearch, setDepartureSearch] = useState<{ parkId: number; select: (position: [number, number]) => void } | null>(null);
  const [addressMapTarget, setAddressMapTarget] = useState<[number, number] | null>(null);
  const addressResultsRef = useRef<HTMLUListElement>(null);
  const {
    addressQuery, setAddressQuery, searchResults, setSearchResults,
    isSearching, addressStatus, setAddressStatus,
    cancelAddressSearch, changeAddressQuery, handleAddressSearch,
    remoteParkResults, parkSearchStatus, retryParkSearch,
  } = useParkAddressSearch(connectivity, isAddressModalOpen && !departureSearch && !pickingPark);
  const duplicateBounds = useMemo(() => newParkCoords ? nearbyParkBounds(newParkCoords) : null, [newParkCoords]);
  const nearbyParksQuery = useQuery({
    queryKey: accountQueryKey(user?.id ?? 0, 'skateparks', 'nearby-duplicate', duplicateBounds),
    queryFn: ({ signal }) => {
      if (!duplicateBounds || !canSearchParkBounds(duplicateBounds)) throw new Error('Invalid nearby park bounds');
      return api.getSkateparks(duplicateBounds, signal);
    },
    enabled: Boolean(user && isAddParkModalOpen && duplicateBounds && canSearchParkBounds(duplicateBounds) && connectivity !== 'offline'),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 30000,
  });
  const nearbyPark = useMemo(() => {
    if (!newParkCoords) return null;
    return [...skateparks, ...(nearbyParksQuery.data ?? [])].reduce<{ park: Skatepark; distance: number } | null>((nearest, park) => {
      const distance = parkDistanceMeters(newParkCoords, park);
      if (!Number.isFinite(distance) || distance > PARK_DUPLICATE_RADIUS) return nearest;
      return !nearest || distance < nearest.distance ? { park, distance } : nearest;
    }, null);
  }, [newParkCoords, skateparks, nearbyParksQuery.data]);

  const [checkInFlow, setCheckInFlow] = useState<CheckInFlow | null>(null);
  const checkInLock = useRef<'locating' | 'checking' | 'sharing' | 'undoing' | null>(null);
  const [recentCheckIn, setRecentCheckIn] = useState<api.OwnedCheckIn | null>(null);
  const [confirmCheckInUndo, setConfirmCheckInUndo] = useState(false);
  const [undoingCheckIn, setUndoingCheckIn] = useState(false);
  const workspaceLifetime = useRef(0);
  useLayoutEffect(() => {
    workspaceLifetime.current += 1;
    return () => { workspaceLifetime.current += 1; };
  }, []);
  const checkInStep = checkInFlow?.step;
  const checkInBusy = undoingCheckIn || checkInStep === 'locating' || checkInStep === 'checking' || checkInStep === 'sharing';
  useChunkReloadBlocker(checkInFlow !== null || undoingCheckIn);
  const checkInHeading = useRef<HTMLHeadingElement>(null);
  const checkInDismiss = useRef<HTMLButtonElement>(null);
  const previousCheckInStep = useRef<CheckInFlow['step'] | undefined>(undefined);

  useEffect(() => {
    const previous = previousCheckInStep.current;
    previousCheckInStep.current = checkInStep;
    if (!previous || !checkInStep || previous === checkInStep) return;
    (checkInBusy ? checkInHeading.current : checkInDismiss.current)?.focus();
  }, [checkInStep, checkInBusy]);




  const userId = user?.id;
  const selectedOutsideMap = selectedParkId !== null && !skateparks.some(park => park.id === selectedParkId)
    ? selectedParkId : null;
  const activityParkIds = useMemo(() => {
    const ids = new Set(skateparks.map(park => park.id));
    if (selectedOutsideMap !== null) ids.add(selectedOutsideMap);
    return [...ids].sort((a, b) => a - b);
  }, [skateparks, selectedOutsideMap]);

  const activityQuery = useQuery({
    queryKey: accountQueryKey(userId ?? 0, 'skateparks', 'activity', activityParkIds),
    queryFn: async ({ signal }) => {
      const counts: Record<number, number> = {};
      const favoriteIds: number[] = [];
      for (let offset = 0; offset < activityParkIds.length; offset += 100) {
        signal.throwIfAborted();
        const activity = await api.getParkActivity(activityParkIds.slice(offset, offset + 100), signal);
        Object.assign(counts, activity.visit_counts);
        favoriteIds.push(...activity.favorite_ids);
      }
      return { counts, favoriteIds };
    },
    enabled: accountAuthorized && userId !== undefined && activityParkIds.length > 0,
    staleTime: 15_000,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const activityData = readableQueryData(activityQuery.data, activityQuery.error, accountAuthorized);
  const activityExpected = accountAuthorized && userId !== undefined && activityParkIds.length > 0;
  const activityIncomplete = activityExpected && activityData === undefined;
  const savedCountIncomplete = activityIncomplete || (activityExpected && activityQuery.isError) || Boolean(user && !accountAuthorized);
  const savedResultsIncomplete = intentFilters.includes('saved') && savedCountIncomplete;
  const logbookCounts = useMemo(() => activityData?.counts ?? {}, [activityData]);
  const accountFavoriteIds = useMemo(() => new Set(activityData?.favoriteIds ?? []), [activityData]);

  const { filteredParks, filterCounts, localParkSuggestions } = useParkFilters({
    skateparks,
    records: spotDNA.records,
    personalParks: localSkate.state.parks,
    accountFavoriteIds,
    parkQuery,
    intentFilters,
    addressQuery,
    isAddressModalOpen,
    departureSearch,
    pickingPark,
  });

  const parkSearchResults = useMemo(() => mergeParkSearchResults(remoteParkResults, localParkSuggestions), [remoteParkResults, localParkSuggestions]);
  const searchParksAndAddresses = !departureSearch && !pickingPark;

  const previousRequestedPark = useRef(requestedParkId);
  useLayoutEffect(() => {
    const closedSelection = previousRequestedPark.current !== null && requestedParkId === null;
    previousRequestedPark.current = requestedParkId;
    if (requestedParkId !== null) {
      if (selectedParkId === null) return;
      const frame = window.requestAnimationFrame(() => {
        const title = document.getElementById('selected-park-title');
        const active = document.activeElement;
        if (active instanceof HTMLElement && ((!wide && active.closest('.ds-park-sheet-header')) || (wide && active.closest('.ds-desktop-park-navigation')))) return;
        if (title && title.getClientRects().length > 0 && !title.closest('[inert], [hidden]') && getComputedStyle(title).visibility === 'visible') {
          title.focus({ preventScroll: true });
        } else if (!wide) {
          listToggle.current?.focus({ preventScroll: true });
        }
      });
      return () => window.cancelAnimationFrame(frame);
    }
    const saved = parkListRestore.current;
    if (!saved && !closedSelection) return;
    const frame = window.requestAnimationFrame(() => {
      parkListRestore.current = null;
      const list = parkListScroller.current;
      if (list && list.clientHeight > 0 && saved?.scrollTop != null) list.scrollTop = saved.scrollTop;
      const row = saved?.rowId != null ? list?.querySelector<HTMLButtonElement>(`[data-park-id="${saved.rowId}"]`) : null;
      const visible = (element: HTMLElement | null | undefined): element is HTMLElement => Boolean(element?.isConnected && element.getClientRects().length && !element.closest('[inert], [hidden], [aria-hidden="true"]') && !element.matches(':disabled') && getComputedStyle(element).visibility === 'visible');
      const directorySearch = document.getElementById('park-directory-search');
      const directoryTrigger = document.getElementById('desktop-park-directory-trigger');
      const target = [row, saved?.trigger, wide ? directorySearch : listToggle.current, directoryTrigger, document.querySelector<HTMLElement>('.ds-map-canvas')].find(visible);
      target?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [requestedParkId, selectedParkId]);

  const [favoriteMapTarget, setFavoriteMapTarget] = useState<Skatepark | null>(null);
  const {
    favoritesOpen, setFavoritesOpen, favorites, favoritesQuery,
    favoritesLoadFailed, favoritesLoading, favoritesStale, favoritesData, nextFavoriteAfter, favoriteMoreStatus,
    favoriteBusy, favoriteErrorPark, selectedFavorite, favoriteLookupQuery,
    loadMoreFavorites, toggleFavorite,
  } = useParkFavorites(user?.id, selectedPark, localSkate.state.parks, localSkate.setSaved, !user || accountAuthorized);
  const showFavoritesSkeleton = useDelayedLoading(favoritesOpen && favoritesLoading && favorites.length === 0);

  function openParkFromList(park: Skatepark, trigger?: HTMLElement) {
    setHoveredParkId(null);
    selectPark(park, trigger);
  }

  const handleSearchResultSelect = (result: NominatimResult) => {
    const lat = Number(result.lat);
    const lng = Number(result.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
    const departure = departureSearch;
    closeAddressModal();
    if (departure) {
      if (departure.parkId === selectedParkId && !pickingPark) departure.select([lat, lng]);
      return;
    }
    if (pickingPark) {
      chooseParkLocation({ lat, lng });
    } else {
      closeParkSelection(true);
      setAddressMapTarget([lat, lng]);
    }
  };

  function chooseParkLocation(coords: { lat: number; lng: number }) {
    setPickingPark(false);
    setSubmissionError(null);
    setSubmissionNotice('');
    setNewParkCoords(coords);
    setIsAddParkModalOpen(true);
  }

  const handleAddPark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !newParkName.trim() || !newParkCoords || parkSubmissionPending.current || nearbyParksQuery.isFetching) return;
    const parkData: SkateparkCreate = {
      name: newParkName.trim(),
      latitude: newParkCoords.lat,
      longitude: newParkCoords.lng,
      country_code: newParkCountry || undefined,
      website_url: parkWebsiteInput.current?.value || '',
    };
    if (!Number.isFinite(parkData.latitude) || Math.abs(parkData.latitude) > 90 ||
        !Number.isFinite(parkData.longitude) || Math.abs(parkData.longitude) > 180) {
      setSubmissionError('homeInvalidParkLocation');
      return;
    }
    parkSubmissionPending.current = true;
    setSubmittingPark(true);
    setSubmissionError(null);
    try {
      const checkSession = captureSessionGeneration();
      const createdPark = await api.addSkatepark(parkData);
      checkSession();
      void queryClient.invalidateQueries({ queryKey: accountQueryKey(user.id, 'skateparks', 'submissions') });
      if (hasSpotDNA(newParkDNA)) spotDNA.setParkDNA(createdPark.id, newParkDNA);
      discardParkDraft();
      setSubmissionNotice('homeParkSubmitted');
    } catch (error) {
      setSubmissionError(error instanceof Error && error.message ? { detail: error.message } : 'homeParkSubmitFailed');
    } finally {
      parkSubmissionPending.current = false;
      setSubmittingPark(false);
    }
  };

  async function confirmCheckIn(park: Skatepark) {
    if (checkInLock.current !== null || checkInFlow?.step !== 'confirm') return;
    setRecentCheckIn(null);
    if (!isLocationContextTrusted() || !foregroundLocation.isAvailable()) {
      setCheckInFlow({ step: 'error', message: messages => !isLocationContextTrusted() ? messages.checkInHttps : messages.checkInBrowserUnavailable });
      return;
    }
    const checkSession = captureSessionGeneration();
    const lifetime = ++workspaceLifetime.current;
    const isCurrent = () => {
      if (workspaceLifetime.current !== lifetime) return false;
      try { checkSession(); return true; } catch { return false; }
    };
    checkInLock.current = 'locating';
    setCheckInFlow({ step: 'locating', park });
    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        foregroundLocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10000 });
      });
      if (!isCurrent()) return;
      const { latitude, longitude, accuracy } = position.coords;
      if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
          !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
          !Number.isFinite(accuracy) || accuracy <= 0) {
        setCheckInFlow({ step: 'error', message: messages => messages.checkInInvalidGps, retryPark: park });
        return;
      }
      checkInLock.current = 'checking';
      setCheckInFlow({ step: 'checking', park });
      let checkIn: api.OwnedCheckIn;
      try {
        checkSession();
        checkIn = await api.checkInToPark(park.id, { latitude, longitude, accuracy });
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent()) return;
        setCheckInFlow({ step: 'error', message: messages => error instanceof Error && !(error instanceof TypeError) ? error.message : messages.checkInServerUnavailable, retryPark: park });
        return;
      }
      setRecentCheckIn(checkIn);
      const saved: CheckInMessage = messages => messages.checkInSavedAtPark.replace('{park}', () => formatParkName(park.name));
      void refreshUser().catch(() => {});
      if (user) {
        void queryClient.invalidateQueries({ queryKey: accountQueryKey(user.id, 'skateparks', 'activity') });
        void queryClient.invalidateQueries({ queryKey: accountQueryKey(user.id, 'skateparks', 'logbook') });
        void queryClient.invalidateQueries({ queryKey: accountQueryKey(user.id, 'skateparks', 'checkins', park.id) });
      }
      if (!user?.is_youth) {
        setCheckInFlow({ step: 'done', message: saved });
        return;
      }
      try {
        checkSession();
        const [pairing] = await queryClient.fetchQuery({
          queryKey: accountQueryKey(user.id, 'guardians', 'pairings'),
          queryFn: ({ signal }) => getGuardianPairings(user.id, user.is_youth, signal),
          staleTime: 0,
          retry: false,
          networkMode: 'always',
        });
        if (!isCurrent()) return;
        if (pairing?.guardian_id && pairing.username) {
          setCheckInFlow({ step: 'offer', guardianId: pairing.guardian_id, username: pairing.username, checkInId: checkIn.id, parkName: park.name });
        } else {
          setCheckInFlow({ step: 'done', message: messages => `${saved(messages)} ${messages.checkInNothingShared}` });
        }
      } catch {
        if (!isCurrent()) return;
        setCheckInFlow({ step: 'done', message: messages => `${saved(messages)} ${messages.checkInGuardianLoadFailed}` });
      }
    } catch (error) {
      if (!isCurrent()) return;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      const message: CheckInMessage = messages => code === 1
        ? messages.checkInGpsBlocked
        : code === 3
          ? messages.checkInGpsTimeout
          : messages.checkInGpsUnavailable;
      setCheckInFlow({ step: 'error', message, retryPark: park });
    } finally {
      if (workspaceLifetime.current === lifetime) checkInLock.current = null;
    }
  }

  async function shareCheckIn() {
    if (checkInLock.current !== null || checkInFlow?.step !== 'offer') return;
    checkInLock.current = 'sharing';
    const { checkInId, guardianId, username } = checkInFlow;
    setCheckInFlow({ ...checkInFlow, step: 'sharing' });
    try {
      const checkSession = captureSessionGeneration();
      await shareGuardianCheckIn(checkInId, guardianId);
      checkSession();
      if (user) void queryClient.invalidateQueries({ queryKey: accountQueryKey(user.id, 'guardians', 'pairings') });
      setCheckInFlow({ step: 'done', message: messages => messages.checkInSharedWith.replace('{username}', () => username) });
    } catch {
      setCheckInFlow({ step: 'error', message: messages => messages.checkInSharingUnconfirmed });
    } finally {
      checkInLock.current = null;
    }
  }

  async function undoRecentCheckIn() {
    if (!user || !recentCheckIn || checkInLock.current !== null || sessionEpoch === null || sessionEpoch !== getSessionGeneration() || sessionCheckFailed || sessionRecovering || sessionRecoveryFailed) return;
    const checkSession = captureSessionGeneration();
    const lifetime = workspaceLifetime.current;
    const identity = recentCheckIn.stable_id;
    checkInLock.current = 'undoing';
    setUndoingCheckIn(true);
    try {
      checkSession();
      await api.removeCheckIn(identity);
      checkSession();
      if (workspaceLifetime.current !== lifetime) return;
      setRecentCheckIn(null);
      setConfirmCheckInUndo(false);
      setCheckInFlow({ step: 'done', removed: true, message: messages => messages.checkInRemoved });
      await refreshCheckInQueries(queryClient, user.id, checkSession, refreshUser).catch(() => undefined);
    } catch (error) {
      try {
        checkSession();
        if (workspaceLifetime.current !== lifetime) return;
        setConfirmCheckInUndo(false);
        setCheckInFlow({ step: 'error', message: messages => rateLimitedErrorMessage(error, messages.checkInRemovalFailed) });
        // The server might have committed deletion before losing its response.
        await refreshCheckInQueries(queryClient, user.id, checkSession, refreshUser).catch(() => undefined);
      } catch { /* The authenticated workspace has changed. */ }
    } finally {
      if (workspaceLifetime.current === lifetime) {
        checkInLock.current = null;
        setUndoingCheckIn(false);
      }
    }
  }

  function closeCheckIn() {
    if (checkInLock.current === 'locating') {
      workspaceLifetime.current += 1;
      checkInLock.current = null;
    } else if (checkInLock.current !== null || checkInBusy) return;
    setRecentCheckIn(null);
    setConfirmCheckInUndo(false);
    setCheckInFlow(null);
  }

  function closeAddParkModal() {
    if (parkSubmissionPending.current) return;
    setIsAddParkModalOpen(false);
    setSubmissionError(null);
  }

  function discardParkDraft() {
    saveParkDraft(user?.id, { name: '', country: '', coords: null });
    setIsAddParkModalOpen(false);
    setNewParkName('');
    setNewParkCountry('');
    setNewParkDNA({});
    setNewParkCoords(null);
    setSubmissionError(null);
  }

  function closeAddressModal() {
    cancelAddressSearch();
    setDepartureSearch(null);
    setIsAddressModalOpen(false);
    setAddressQuery('');
    setAddressStatus('');
    setSearchResults([]);
  }

  function toggleParkPicking() {
    setSubmissionNotice('');
    closeParkList();
    if (!pickingPark && newParkCoords) {
      setIsAddParkModalOpen(true);
      return;
    }
    if (pickingPark && newParkCoords) setIsAddParkModalOpen(true);
    setPickingPark(!pickingPark);
  }

  const mapNotices = <>
    {unresolvedParkLink && <div className="space-y-2">
      <p role={linkedParkMissing || requestedParkId === null || linkedParkQuery.isError ? 'alert' : 'status'} className="text-sm text-ink-muted">{parkLinkMessage}</p>
      <div className="flex flex-wrap gap-2">
        {requestedParkId !== null && !linkedParkMissing && linkedParkQuery.isError && connectivity !== 'offline' && <button type="button" className="ds-btn ds-btn-secondary" disabled={linkedParkQuery.isFetching} onClick={() => void linkedParkQuery.refetch()}>{text.retry}</button>}
        <button type="button" className="ds-btn ds-btn-ghost" onClick={() => closeParkSelection()}>{text.homeClose}</button>
      </div>
    </div>}
    {spotDNA.storageFailed && <p role="status" className="text-sm text-danger">{text.skateStorageFailed}</p>}
    {spotDNA.limitReached && <p role="status" className="text-sm text-danger">{text.skateStorageLimit}</p>}
    {pickingPark && <p role="status" className="text-xs text-ink-muted">{newParkCoords ? text.homeCorrectParkLocation : text.homePickPublicPark}</p>}
    {wide && submissionNotice && <p role="status" className="text-xs text-success">{text[submissionNotice]}</p>}
    {usingRecentParkCache && !regionalOverview && <p role="status" className="text-sm text-ink-muted">{text.homeShowingCachedParks}</p>}
    {mapNeedsZoom && !regionalOverview && <p role="status" className="text-sm text-ink-muted">{text.homeZoomToLoadParks}</p>}
    {regionalOverview && !discoveryError && <p role="status" className="text-sm text-ink-muted">{parksLoading ? text.homeRegionalLoading : regionalClusters.length ? text.homeRegionalOverview : text.homeRegionalEmpty}</p>}
    {regionalOverview && discoveryError && <div className="flex items-center justify-between gap-2"><p role="alert" className="text-xs text-danger">{text.homeRegionalFailed}</p><button type="button" className="ds-btn ds-btn-secondary shrink-0" onClick={retryDiscovery}>{text.retry}</button></div>}
    {parkError && !regionalOverview && <div className="flex items-center justify-between gap-2">
      <p role="alert" className="text-xs leading-4 text-danger">{text[parkError]}{skateparks.length > 0 ? text.homeShowingLastParks : ''}</p>
      {(discoveryError === 'network' || discoveryError === 'rate-limited') && !mapNeedsZoom && <button type="button" className="ds-btn ds-btn-secondary shrink-0" onClick={retryDiscovery}>{text.retry}</button>}
    </div>}
    {!parksLoading && !parkError && !mapNeedsZoom && parkResultLimited && <p role="status" className="text-xs text-ink-muted">{text.homeZoomForMoreParks}</p>}
  </>;
  const hasMapNotice = unresolvedParkLink || spotDNA.storageFailed || spotDNA.limitReached || pickingPark || (wide && submissionNotice) || usingRecentParkCache || parkError || mapNeedsZoom || (!parksLoading && !mapNeedsZoom && parkResultLimited);

  const desktopParkIndex = selectedPark ? filteredParks.findIndex(park => park.id === selectedPark.id) : -1;
  const desktopParkNavigation = wide && selectedPark ? <div role="group" aria-label={text.skateNearbyParks} className="ds-desktop-park-navigation flex shrink-0 items-center gap-1">
    <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.skatePreviousPark} title={text.skatePreviousPark} disabled={desktopParkIndex <= 0} onClick={() => selectPark(filteredParks[desktopParkIndex - 1])}><ChevronRightIcon className="size-4 rotate-180" aria-hidden="true" /></button>
    <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.skateNextPark} title={text.skateNextPark} disabled={desktopParkIndex < 0 || desktopParkIndex >= filteredParks.length - 1} onClick={() => selectPark(filteredParks[desktopParkIndex + 1])}><ChevronRightIcon className="size-4" aria-hidden="true" /></button>
  </div> : null;
  const sheetAvailable = !wide && !pickingPark && !mapRouteActive;
  const selectedSheetOpen = sheetAvailable && selectedPark !== null;
  const desktopDetailOpen = wide && selectedPark !== null && !pickingPark && !mapRouteActive;
  const parkDetailOpen = selectedSheetOpen || desktopDetailOpen;
  const showParkRail = wide ? !mapRouteActive && (desktopDetailOpen || !desktopDirectoryCollapsed) : sheetAvailable;
  function openDesktopDirectory() {
    if (mapRouteActive) return;
    pendingSearchFocus.current = true;
    setDesktopDirectoryCollapsed(false);
  }
  function closeDesktopDirectory() {
    desktopDirectoryScrollTop.current = parkListScroller.current?.scrollTop ?? desktopDirectoryScrollTop.current;
    setHoveredParkId(null);
    setDesktopDirectoryCollapsed(true);
    requestAnimationFrame(() => document.getElementById('desktop-park-directory-trigger')?.focus({ preventScroll: true }));
  }
  const mobileListOpen = sheetAvailable && !selectedSheetOpen && showParkList;
  const mobileSheetPosition = selectedSheetOpen ? selectedSheetSnap : mobileListOpen ? sheetSnap : 'peek';
  const sheet = useParkSheetGesture(sheetAvailable, mobileSheetPosition, setSheetPosition, selectedSheetOpen ? mobileInspectorScroller : parkListScroller, selectedSheetOpen ? mobileInspectorHost : null);
  const favoritesButton = !pickingPark ? (
    <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost ds-map-toolbar-icon pointer-events-auto shrink-0"
      aria-label={text.homeFavoriteParks} title={text.homeFavoriteParks} aria-haspopup="dialog" onClick={() => setFavoritesOpen(true)}>
      <StarIcon aria-hidden="true" />
    </button>
  ) : null;
  const parkIsFavorite = selectedFavorite?.saved ?? (selectedPark !== null && (localSkate.state.parks[selectedPark.id]?.saved === true || (accountAuthorized && favoriteLookupQuery.isSuccess && favoriteLookupQuery.data === true) || accountFavoriteIds.has(selectedPark.id)));
  const favoriteActionLabel = !selectedFavorite ? text.mapFavoritePark : parkIsFavorite ? text.mapRemoveFavorite : text.mapAddFavorite;
  const favoriteAction = selectedPark?.status === 'verified' ? (
    selectedFavorite?.saved === null ? (
      <button type="button" className="ds-park-action-tile" aria-label={`${text.retry} · ${text.mapFavoritePark}`} title={`${text.retry} · ${text.mapFavoritePark}`}
        disabled={favoriteBusy} onClick={() => { void favoriteLookupQuery.refetch(); }}>
        <StarIcon aria-hidden="true" className={`size-4 shrink-0${parkIsFavorite ? ' fill-current' : ''}`} /><span>{text.retry}</span>
      </button>
    ) : (
      <button type="button" className="ds-park-action-tile" disabled={!selectedFavorite || favoriteBusy}
        aria-label={favoriteActionLabel} title={favoriteActionLabel}
        aria-pressed={selectedFavorite ? parkIsFavorite : undefined} aria-busy={favoriteBusy || favoriteLookupQuery.isFetching} onClick={() => void toggleFavorite(selectedPark)}>
        <StarIcon aria-hidden="true" className={`size-4 shrink-0${parkIsFavorite ? ' fill-current' : ''}`} /><span>{text.skateSaved}</span>
      </button>
    )
  ) : null;
  const sessionLabel = text.skateSessionCount.replace('{count}', sessionStops.length.toLocaleString(language));
  const sessionButton = sessionStops.length > 0 && !pickingPark ? <button type="button" aria-haspopup="dialog" aria-expanded={sessionOpen} aria-label={sessionLabel} title={sessionLabel} className={wide ? 'ds-btn ds-btn-secondary ds-park-filter-trigger pointer-events-auto min-w-0 tabular-nums' : 'ds-btn ds-btn-icon ds-btn-ghost ds-map-toolbar-icon relative shrink-0 pointer-events-auto text-accent-text'} onClick={() => setSessionOpen(true)}>{wide ? sessionLabel : <><MapIcon aria-hidden="true" className="size-4" /><span aria-hidden="true" className="absolute end-1 top-0.5 text-[10px] font-semibold tabular-nums">{sessionStops.length.toLocaleString(language)}</span></>}</button> : null;
  const addParkButton = user ? (
    <button type="button" className={`shrink-0 ${pickingPark ? (wide ? 'ds-btn ds-btn-secondary w-[var(--ds-button-size)] px-0' : 'ds-btn ds-btn-secondary') : 'ds-btn ds-btn-icon ds-btn-ghost ds-map-toolbar-icon'}`} title={pickingPark ? text.homeCancelPin : text.homeAddParkButton} onClick={toggleParkPicking}>
              {pickingPark ? <XMarkIcon aria-hidden="true" className="size-4" /> : <PlusIcon aria-hidden="true" />}
              <span className={pickingPark && !wide ? undefined : 'sr-only'}>{pickingPark ? text.homeCancelPin : text.homeAddParkButton}</span>
            </button>
  ) : null;

  useEffect(() => {
    if (!wide) {
      pendingSearchFocus.current = false;
      return;
    }
    if (!pendingSearchFocus.current || requestedParkId !== null || desktopDirectoryCollapsed || pickingPark || mapRouteActive) return;
    const frame = requestAnimationFrame(() => {
      pendingSearchFocus.current = false;
      if (parkListScroller.current) parkListScroller.current.scrollTop = desktopDirectoryScrollTop.current;
      document.getElementById('park-directory-search')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [wide, requestedParkId, desktopDirectoryCollapsed, pickingPark, mapRouteActive]);

  useEffect(() => {
    if (mapRouteActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"]') && !(event.key === 'Escape' && event.target.id === 'park-directory-search')) return;
      if (Array.from(document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"]')).some(element => element.getClientRects().length > 0)) return;
      if (event.key === '/' && wide && !pickingPark) {
        event.preventDefault();
        if (requestedParkId !== null || desktopDirectoryCollapsed) {
          pendingSearchFocus.current = true;
          setDesktopDirectoryCollapsed(false);
          if (requestedParkId !== null) closeParkSelection();
        } else {
          document.getElementById('park-directory-search')?.focus({ preventScroll: true });
        }
      } else if (event.key === 'Escape') {
        if (pickingPark) {
          event.preventDefault();
          toggleParkPicking();
        } else if (hasParkLink) {
          event.preventDefault();
          closeParkSelection();
        } else if (!wide && showParkList) {
          event.preventDefault();
          closeParkList();
        } else if (wide && !desktopDirectoryCollapsed) {
          event.preventDefault();
          closeDesktopDirectory();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });

  return (
    <section aria-labelledby="park-map-title" className="ds-map-workspace bg-ds-canvas" data-park-sheet={sheetAvailable ? mobileSheetPosition : undefined} data-selected-sheet={selectedSheetOpen ? 'true' : undefined}>
      <h1 id="park-map-title" className="sr-only">{text.homeMapHeading}</h1>
      {showDiscoveryProgress && <div role="status" className="ds-map-discovery-progress"><span className="sr-only">{text.homeUpdatingParks}</span></div>}
      {!wide && <div className="ds-map-overlay-start pointer-events-none absolute top-3 z-10 flex max-w-[calc(100%-5rem)] flex-col items-start gap-2">
        {!mapRouteActive && !showParkRail && <div className="pointer-events-auto flex flex-wrap items-center gap-1">
          {addParkButton}
          {favoritesButton}
          {sessionButton}
        </div>}
        {submissionNotice && <div role="status" className="ds-map-controls pointer-events-auto px-3 py-2 text-sm text-success">{text[submissionNotice]}</div>}
        {!mobileListOpen && hasMapNotice && <div className="ds-map-controls pointer-events-auto space-y-2 p-2">{mapNotices}</div>}
      </div>}
      {wide && !showParkRail && (!mapRouteActive || hasMapNotice) && <div className="pointer-events-none absolute top-3 left-3 z-10 flex max-w-72 flex-col items-start gap-2">
        {!mapRouteActive && <div className="pointer-events-auto flex flex-wrap items-center gap-1">
          <button id="desktop-park-directory-trigger" type="button" className="ds-btn ds-btn-secondary ds-map-controls shrink-0" aria-expanded={false} aria-keyshortcuts="/" onClick={openDesktopDirectory}><MapPinIcon className="size-4 shrink-0" aria-hidden="true" />{text.homeParkList}</button>
          {favoritesButton}
          {addParkButton}
          {sessionButton}
        </div>}
        {hasMapNotice && <div className="ds-map-controls pointer-events-auto space-y-2 p-2">{mapNotices}</div>}
      </div>}
      {showParkRail && <div ref={sheet.railRef} className="ds-map-rail ds-park-directory bg-surface">
        <div className={`ds-park-sheet-header shrink-0 ${wide ? 'px-4 pt-4 pb-2' : 'px-3 pb-2 pt-4'}`}>
          <div className="flex items-center justify-between gap-2">
            {!wide && <button ref={listToggle} type="button" className="ds-park-sheet-handle flex min-h-[var(--ds-button-size)] min-w-0 flex-1 touch-none select-none items-center gap-2 text-start focus-visible:outline-2 focus-visible:outline-current" aria-expanded={mobileSheetPosition !== 'peek'} aria-controls={selectedSheetOpen ? 'mobile-park-details' : 'visible-parks'} title={mobileSheetPosition === 'full' ? text.mapBackToMap : selectedSheetOpen ? text.skateExpandDetails : text.homeParkList}
              {...sheet.handleProps}
              onKeyDown={event => {
                if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  stepSheet(event.key === 'ArrowUp' ? 1 : -1);
                }
              }}
              onClick={event => {
                if (sheet.suppressClick.current && event.detail !== 0) { sheet.suppressClick.current = false; return; }
                setHoveredParkId(null);
                if (mobileSheetPosition === 'full') setSheetPosition('peek');
                else stepSheet(1);
              }}>
              <span className="ds-park-sheet-grabber" aria-hidden="true" />
              {mobileSheetPosition === 'full' ? <ChevronDownIcon className="size-4 shrink-0" aria-hidden="true" /> : <ChevronUpIcon className="size-4 shrink-0" aria-hidden="true" />}
              <span className="min-w-0 text-start"><span className="flex min-w-0 items-baseline gap-1 text-sm font-semibold"><span className="truncate">{selectedSheetOpen && selectedPark ? formatParkName(selectedPark.name) : 'Skateparks'}</span>{!selectedSheetOpen && (skateparks.length > 0 || (!mapNeedsZoom && !parksLoading && !parkError)) && <span className="shrink-0 font-normal tabular-nums text-ink-muted">({filteredParks.length.toLocaleString(language)})</span>}</span>{selectedSheetOpen && selectedPark ? (
                  (localSkate.state.parks[selectedPark.id]?.skatedOn || (logbookCounts[selectedPark.id] ?? 0) > 0) && <span className="block text-xs font-normal text-ink-muted">{text.skateSkated}</span>
                ) : localSkate.skatedCount > 0 && <span className="block text-xs font-normal tabular-nums text-ink-muted">{(localSkate.skatedCount === 1 ? text.skatePassportCountOne : text.skatePassportCount).replace('{count}', localSkate.skatedCount.toLocaleString(language))}</span>}</span>
            </button>}
            {desktopDetailOpen ? <button type="button" className="ds-btn ds-btn-ghost min-w-0" onClick={() => { if (desktopDirectoryCollapsed) openDesktopDirectory(); closeParkSelection(); }}><ChevronRightIcon className="size-4 rotate-180" aria-hidden="true" />{text.parkDirectoryBack}</button> : <h2 id="visible-parks-title" className={`ds-park-directory-title min-w-0 text-base font-semibold ${wide ? '' : 'sr-only'}`}>{text.homeParksInView}</h2>}
            <div className={`flex shrink-0 items-center ${wide ? 'gap-1' : 'gap-0'}`}>
              {parkDetailOpen ? <>
                {!wide && sessionButton}
                {!wide && addParkButton}
                {desktopParkNavigation}
              </> : <>
                {favoritesButton}
                {!wide && <ParkQuickFilters iconOnly counts={filterCounts} savedCountIncomplete={savedCountIncomplete} resultCount={savedResultsIncomplete ? null : filteredParks.length} prioritizeIndoor={prioritizeIndoor} active={intentFilters} onToggle={toggleIntent} onReset={() => setIntentFilters([])} />}
                {!wide && sessionButton}
                {!wide && addParkButton}
              </>}
              {parkDetailOpen ? <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost ds-map-toolbar-icon shrink-0" aria-label={text.closeParkDetails} title={text.closeParkDetails} onClick={() => closeParkSelection()}><XMarkIcon aria-hidden="true" className="size-4" /></button> : wide ? <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost ds-directory-toggle shrink-0" aria-expanded={true} aria-controls="visible-parks" aria-label={text.mapBackToMap} title={text.mapBackToMap} onClick={closeDesktopDirectory}><XMarkIcon className="size-4" aria-hidden="true" /></button> : mobileListOpen ? <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost ds-map-toolbar-icon shrink-0" aria-label={text.homeClose} title={text.homeClose} onClick={closeParkList}><XMarkIcon aria-hidden="true" className="size-4" /></button> : null}
            </div>
          </div>
          {!parkDetailOpen && <p role="status" aria-live="polite" aria-atomic="true" className={wide ? 'mt-1 text-xs leading-4 text-ink-muted tabular-nums' : 'sr-only'}>
            {mapNeedsZoom && !skateparks.length ? '' : parksLoading && !skateparks.length ? '' : savedResultsIncomplete || (parkError && !skateparks.length) ? text.homeParkCountUnavailable : (parkQuery.trim() || intentFilters.length ? text.homeParkCountFiltered : filteredParks.length === 1 ? text.homeParkCountOne : text.homeParkCountMany).replace('{count}', () => filteredParks.length.toLocaleString(language)).replace('{total}', () => skateparks.length.toLocaleString(language))}
          </p>}
          {wide && (parkDetailOpen ? sessionButton && <div className="mt-2 flex items-center gap-2">{sessionButton}</div> : <div className="ds-directory-filters mt-2 flex min-w-0 flex-nowrap items-center gap-2"><ParkQuickFilters counts={filterCounts} savedCountIncomplete={savedCountIncomplete} resultCount={savedResultsIncomplete ? null : filteredParks.length} prioritizeIndoor={prioritizeIndoor} active={intentFilters} onToggle={toggleIntent} onReset={() => setIntentFilters([])} />{sessionButton}</div>)}
        </div>
        {parkDetailOpen && <div id="mobile-park-details" ref={mobileInspectorScroller} inert={selectedSheetOpen && selectedSheetSnap === 'peek'} className="ds-map-list ds-park-detail-scroll min-h-0 flex overscroll-contain">
          <div ref={setMobileInspectorHost} className="ds-mobile-inspector-host min-w-0" />
        </div>}
        {!parkDetailOpen && <div id="visible-parks" role="region" aria-labelledby="visible-parks-title" className={`ds-map-list ${wide || mobileListOpen ? 'flex' : 'hidden'}`}>
          {hasMapNotice && <div className="shrink-0 px-3 pb-2">{mapNotices}</div>}
          {accountAuthorized && activityData !== undefined && (activityQuery.isRefetching || activityQuery.isError) && <div className="shrink-0 px-3 pb-2"><RefreshNotice refreshing={activityQuery.isRefetching} stale={activityQuery.isError} error={activityQuery.error} onRetry={() => void activityQuery.refetch()} /></div>}
          {user && !accountAuthorized && <p role="status" className="ds-meta px-3 pb-2">{text.refreshSessionRequired}</p>}
          {activityIncomplete && <div className="shrink-0 space-y-2 px-3 pb-2">
            {activityQuery.isError && !activityQuery.isFetching ? <><p role="alert" className="ds-meta">{rateLimitedErrorMessage(activityQuery.error, text.parkActivityUnavailable)}</p><button type="button" className="ds-btn ds-btn-secondary" disabled={connectivity === 'offline'} onClick={() => void activityQuery.refetch()}>{text.retry}</button></> : <p role="status" className="ds-meta">{text.parkActivityLoading}</p>}
          </div>}
          <div className="shrink-0 px-3 pt-1 pb-2">
            <label htmlFor="park-directory-search" className="sr-only">{text.homeFilterParksLabel}</label>
            <SearchField shortcut={wide ? '/' : undefined}>
              <input id="park-directory-search" aria-keyshortcuts={wide ? '/' : undefined} type="search" enterKeyHint="done" autoComplete="off" onFocus={() => { if (!wide) setSheetPosition('full'); }} placeholder={text.homeFilterParks} value={parkQuery} onChange={event => setParkQuery(event.target.value)} className="ds-input ds-park-directory-filter" />
            </SearchField>
            <ParkActiveFilters active={intentFilters} onToggle={toggleIntent} />
          </div>
          <div ref={parkListScroller} className="ds-park-list-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain" aria-busy={parksLoading}>
            {filteredParks.length ? <ul>
            {filteredParks.map(park => <li key={park.id} className={filteredParks.length > 50 ? 'ds-park-directory-deferred-row' : undefined}>
              <button type="button" data-park-id={park.id} disabled={pickingPark} aria-pressed={selectedParkId === park.id} data-hovered={wide && hoveredParkId === park.id ? 'true' : undefined} onPointerEnter={event => { if (!pickingPark && event.pointerType === 'mouse' && supportsMapHover()) setHoveredParkId(park.id); }} onPointerLeave={() => setHoveredParkId(current => current === park.id ? null : current)} onClick={event => openParkFromList(park, event.currentTarget)} className="map-row ds-park-directory-row group flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left">
                <MapPinIcon aria-hidden="true" className="size-4 shrink-0 text-ink-muted group-aria-pressed:text-primary-text" />
                <span className="min-w-0 flex-1">
                  <span className="ds-park-directory-name block truncate text-sm font-semibold leading-5">{formatParkName(park.name)}</span>
                  {(park.country_code || (user && (logbookCounts[park.id] ?? 0) > 0)) && <span className="block truncate text-xs leading-4 text-ink-muted tabular-nums">
                    {[park.country_code, user && logbookCounts[park.id] ? (logbookCounts[park.id] === 1 ? text.homeVisitOne : text.homeVisitMany).replace('{count}', () => logbookCounts[park.id].toLocaleString(language)) : null].filter(Boolean).join(' · ')}
                  </span>}
                </span>
                <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-ink-muted" />
              </button>
            </li>)}
            </ul> : parksLoading && skateparks.length === 0 && !mapNeedsZoom && !parkError ? <ul aria-hidden="true" data-loading-placeholder={!showParkSkeleton ? 'waiting' : undefined}>
              {Array.from({ length: 4 }, (_, index) => <li key={index} className="ds-park-directory-row flex min-h-14 items-center gap-3 px-3 py-2"><span className="ds-skeleton size-4 shrink-0" /><span className="grid min-w-0 flex-1 gap-2"><span className="ds-skeleton h-4 w-3/4" /><span className="ds-skeleton h-3 w-1/3" /></span><span className="ds-skeleton size-4 shrink-0" /></li>)}
            </ul> : !savedResultsIncomplete && !mapNeedsZoom && (skateparks.length > 0 || (!parksLoading && !parkError)) && <div className="ds-empty-state px-4">
              <p className="ds-h3">{skateparks.length ? text.homeNoMatchingParks : text.homeNoVisibleParks}</p>
              <p className="ds-meta mt-2">{skateparks.length ? (intentFilters.length ? text.skateFilterEmpty : text.homeTryOtherParkName) : text.homeExploreWiderArea}</p>
               {(intentFilters.length > 0 || parkQuery.trim()) && <button type="button" className="ds-btn ds-btn-secondary mt-3" onClick={() => { setIntentFilters([]); setParkQuery(''); document.getElementById('park-directory-search')?.focus(); }}>{text.skateFilterReset}</button>}
            </div>}
          </div>

        </div>}
      </div>}
      <div className="ds-map-canvas bg-secondary" role="region" aria-label={text.homeInteractiveMap} tabIndex={-1}>
        <Map regionalClusters={regionalOverview ? regionalClusters : undefined} desktopDirectoryCollapsed={wide ? !showParkRail : undefined} onIndoorPriorityChange={setPrioritizeIndoor} mobileInspectorHost={parkDetailOpen ? mobileInspectorHost : undefined} localMarks={localSkate.state.parks} accountFavoriteIds={accountFavoriteIds} sessionStops={sessionStops} selectedDNA={selectedPark ? spotDNA.records[selectedPark.id] : undefined} onChangeDNA={selectedPark ? value => { spotDNA.setParkDNA(selectedPark.id, value); } : undefined} localParkActions={selectedPark ? meetupAction => <ParkPersonalActions park={selectedPark} local={sessionLocal} favoriteAction={favoriteAction} meetupAction={meetupAction} /> : undefined} onBoundsChange={handleViewportChange} onMovementStart={handleMovementStart} onRouteActiveChange={setMapRouteActive} skateparks={filteredParks} logbookCounts={logbookCounts} onCheckIn={park => setCheckInFlow({ step: 'confirm', park })}
          onOpenAddressModal={() => { setDepartureSearch(null); setIsAddressModalOpen(true); }}
          onOpenDepartureAddress={(parkId, select) => {
            if (parkId !== selectedParkId || pickingPark) return;
            setDepartureSearch({ parkId, select });
            setIsAddressModalOpen(true);
          }} pickingPark={pickingPark} onPickPark={chooseParkLocation}
          selectedPark={selectedPark} requestedParkId={requestedParkId} addressMapTarget={addressMapTarget} favoriteMapTarget={favoriteMapTarget}
          favoriteError={selectedPark && favoriteErrorPark === selectedPark.id ? text.mapFavoriteFailed : undefined} hoveredParkId={pickingPark || !wide ? null : hoveredParkId} onHoverPark={setHoveredParkId} onSelectPark={selectPark} onMapBackgroundTap={selectedSheetOpen && selectedSheetSnap !== 'peek' ? () => setSheetPosition('peek') : undefined} countryCode={user?.profile.country_code} />
      </div>

      <Dialog open={favoritesOpen} onClose={setFavoritesOpen} className="relative z-50">
        <div className="workspace-scrim" aria-hidden="true" />
        <div className="ds-dialog-viewport flex items-end justify-center md:items-center md:p-4">
          <DialogPanel className="ds-modal flex max-h-[min(100%,75dvh,32rem)] w-full max-w-md flex-col gap-3 rounded-t-xl rounded-b-none md:rounded-xl">
            <div className="flex items-center justify-between gap-3">
              <DialogTitle className="ds-h2">{text.homeFavoriteParks}</DialogTitle>
              <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost shrink-0" aria-label={text.homeClose} onClick={() => setFavoritesOpen(false)} data-autofocus>
                <XMarkIcon aria-hidden="true" className="size-4" />
              </button>
            </div>
            {user && !accountAuthorized && <p role="status" className="ds-meta">{text.refreshSessionRequired}</p>}
            <RefreshNotice refreshing={favoritesData !== undefined && favoritesQuery.isRefetching} stale={favoritesStale} error={favoritesQuery.error} onRetry={() => void favoritesQuery.refetch()} />
            {favoritesLoadFailed && <div className="space-y-2">
              <p role="alert" className="ds-meta">{rateLimitedErrorMessage(favoritesQuery.error, text.parkAccountFavoritesUnavailable)}</p>
              <button type="button" className="ds-btn ds-btn-secondary" disabled={favoritesQuery.isFetching} onClick={() => { void favoritesQuery.refetch(); }}>{text.homeFavoritesRetry}</button>
            </div>}
            {favoritesLoading && <p role="status" className="ds-meta">{text.homeFavoritesLoading}</p>}
            {favoritesLoading && favorites.length === 0 && <ul aria-hidden="true" data-loading-placeholder={showFavoritesSkeleton ? undefined : 'waiting'}>
              {Array.from({ length: 3 }, (_, index) => <li key={index} className="flex min-h-[var(--ds-button-size)] items-center gap-2 px-2 py-1"><span className="ds-skeleton size-4 shrink-0" /><span className="ds-skeleton h-4 w-2/3" /><span className="ds-skeleton ms-auto size-4 shrink-0" /></li>)}
            </ul>}
            {favorites.length === 0 ? ((!user || accountAuthorized) && !favoritesLoading && !favoritesLoadFailed && !favoritesStale && (!user || favoritesData !== undefined) && nextFavoriteAfter === null && <div className="ds-empty-state space-y-3"><p className="ds-meta">{text.homeFavoritesEmpty}</p><button type="button" className="ds-btn ds-btn-secondary" onClick={() => setFavoritesOpen(false)}>{text.logExploreMap}</button></div>)
              : <ul className="min-h-0 overflow-y-auto overscroll-contain">
                {[...favorites].sort((a, b) => a.name.localeCompare(b.name, language) || a.id - b.id).map(park => <li key={park.id}>
                  <button type="button" className="map-row flex min-h-[var(--ds-button-size)] w-full items-center gap-2 rounded-md px-2 py-1 text-start text-sm focus-visible:outline-2 focus-visible:outline-current"
                    onClick={() => { setFavoritesOpen(false); openParkFromList(park); setFavoriteMapTarget({ ...park }); }}>
                    <MapPinIcon aria-hidden="true" className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 wrap-break-word">{formatParkName(park.name)}</span>
                    <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0" />
                  </button>
                </li>)}
              </ul>}
            {nextFavoriteAfter !== null && <div>
              {favoriteMoreStatus === 'error' && <p role="alert" className="ds-meta">{rateLimitedErrorMessage(favoritesQuery.error, text.homeFavoritesLoadFailed)}</p>}
              <button type="button" className="ds-btn ds-btn-secondary" disabled={favoritesQuery.isFetching} onClick={() => void loadMoreFavorites()}>
                {favoriteMoreStatus === 'loading' ? text.homeFavoritesLoading : favoriteMoreStatus === 'error' ? text.homeFavoritesRetry : text.rideLoadMore}
              </button>
            </div>}
          </DialogPanel>
        </div>
      </Dialog>

      <Dialog open={checkInFlow !== null} onClose={closeCheckIn} className="relative z-50">
      <div aria-hidden="true" className="workspace-scrim" />
      <div className="ds-dialog-viewport overflow-y-auto md:p-4">
        <div className="flex min-h-full items-end justify-center md:items-center">
          <DialogPanel className="ds-modal w-full max-w-md rounded-t-xl rounded-b-none md:rounded-xl">
            <div className="flex items-center justify-between gap-3">
              <DialogTitle ref={checkInHeading} tabIndex={-1} className="ds-h2 min-w-0">
                {checkInFlow?.step === 'error' ? text.homeCheckInStatus : checkInFlow?.step === 'done' ? (checkInFlow.removed ? text.homeCheckInStatus : text.homeCheckInSaved) : checkInFlow?.step === 'offer' || checkInFlow?.step === 'sharing' ? text.homeShareCheckInQuestion : text.homeConfirmParkCheckIn}
              </DialogTitle>
              <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.homeClose} disabled={checkInBusy && checkInStep !== 'locating'} onClick={closeCheckIn}><XMarkIcon className="size-4" aria-hidden="true" /></button>
            </div>
            {checkInFlow?.step === 'confirm' && <>
              <p className="mt-2 wrap-break-word text-sm font-medium">{formatParkName(checkInFlow.park.name)}</p>
              <p className="mt-1 text-sm text-ink-muted">{text.homeCheckInLocationNotice}</p>
            </>}
            {checkInFlow?.step === 'offer' && <p className="mt-2 wrap-break-word text-sm text-ink-muted">{text.homeCheckInShareOffer.replace(/\{(park|cred|username)\}/g, (_, key) => key === 'park' ? formatParkName(checkInFlow.parkName) : key === 'cred' ? (10).toLocaleString(language) : checkInFlow.username)}</p>}
            {checkInBusy && <p role="status" className="mt-2 text-sm text-ink-muted">{undoingCheckIn ? text.checkInRemoving : checkInFlow?.step === 'locating' ? text.homeWaitingForLocation : checkInFlow?.step === 'sharing' ? text.homeSharingCheckIn : text.homeFinishingCheckIn}</p>}
            {(checkInFlow?.step === 'done' || checkInFlow?.step === 'error') && <p role={checkInFlow.step === 'error' ? 'alert' : 'status'} className={`mt-2 wrap-break-word text-sm ${checkInFlow.step === 'error' ? 'text-danger' : 'text-ink-muted'}`}>{checkInFlow.message(text)}</p>}
            {checkInStep === 'locating' && <div className="mt-5 flex justify-end border-t border-border pt-4">
              <button type="button" className="ds-btn ds-btn-secondary" onClick={closeCheckIn}>{text.homeCancel}</button>
            </div>}
            {!checkInBusy && <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-border pt-4">
              <button ref={checkInDismiss} type="button" data-autofocus className={`ds-btn ${checkInFlow?.step === 'offer' || checkInFlow?.step === 'done' || (checkInFlow?.step === 'error' && !checkInFlow.retryPark) ? 'ds-btn-primary' : 'ds-btn-secondary'}`} onClick={closeCheckIn}>{checkInFlow?.step === 'offer' ? text.homeKeepCheckInPrivate : checkInFlow?.step === 'confirm' ? text.homeCancel : checkInFlow?.step === 'error' ? text.homeClose : text.homeDone}</button>
              {checkInFlow?.step === 'confirm' && <button type="button" className="ds-btn ds-btn-primary" onClick={() => void confirmCheckIn(checkInFlow.park)}>{text.mapCheckIn}</button>}
              {checkInFlow?.step === 'error' && checkInFlow.retryPark && <button type="button" className="ds-btn ds-btn-primary" onClick={() => { if (checkInFlow.retryPark) setCheckInFlow({ step: 'confirm', park: checkInFlow.retryPark }); }}>{text.homeTryAgain}</button>}
              {checkInFlow?.step === 'offer' && <button type="button" className="ds-btn ds-btn-secondary" onClick={() => void shareCheckIn()}>{text.homeShareCheckIn}</button>}
              {recentCheckIn && (checkInFlow?.step === 'done' || checkInFlow?.step === 'offer' || checkInFlow?.step === 'error') && <button type="button" className="ds-btn ds-btn-ghost text-danger" disabled={sessionCheckFailed || sessionRecovering || sessionRecoveryFailed || sessionEpoch !== getSessionGeneration()} onClick={() => setConfirmCheckInUndo(true)}>{text.checkInUndo}</button>}
            </div>}
          </DialogPanel>
        </div>
      </div>
    </Dialog>

    {confirmCheckInUndo && recentCheckIn && <ConfirmationDialog open title={text.checkInRemoveQuestion} message={text.checkInRemoveWarning} confirmLabel={text.checkInRemoveVisit} destructive confirmDisabled={undoingCheckIn || sessionEpoch !== getSessionGeneration() || sessionCheckFailed || sessionRecovering || sessionRecoveryFailed} onCancel={() => { if (!checkInLock.current) setConfirmCheckInUndo(false); }} onConfirm={() => void undoRecentCheckIn()} />}

    <Dialog open={isAddressModalOpen} onClose={closeAddressModal} className="relative z-50">
        <div aria-hidden="true" className="workspace-scrim" />
        <div className="ds-dialog-viewport overflow-y-auto md:p-4">
          <div className="flex min-h-full items-end justify-center md:items-center">
            <DialogPanel className="ds-modal w-full max-w-md rounded-t-xl rounded-b-none md:rounded-xl">
              <div className="flex items-center justify-between gap-3">
                <DialogTitle className="ds-h2 min-w-0">{departureSearch ? text.mapManualOrigin : text.homeFindLocation}</DialogTitle>
                <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.homeClose} onClick={closeAddressModal}><XMarkIcon className="size-4" aria-hidden="true" /></button>
              </div>
              <form onSubmit={handleAddressSearch} className="mt-4 space-y-4" aria-busy={isSearching}>
                <div>
                  <label htmlFor="park-address" className="ds-label mb-1">{searchParksAndAddresses ? text.parkSearchLabel : text.homeAddressLabel} <span className="text-danger" aria-hidden="true">*</span></label>
                  <SearchField>
                    <input id="park-address" type="search" enterKeyHint="search" autoComplete="off" data-autofocus value={addressQuery} onChange={event => changeAddressQuery(event.target.value)} required maxLength={250} className="ds-input" aria-controls={parkSearchResults.length || searchResults.length ? 'park-address-results' : undefined} onKeyDown={event => {
                      if (event.defaultPrevented || isComposingKey(event.nativeEvent) || event.key !== 'ArrowDown') return;
                      const first = addressResultsRef.current?.querySelector<HTMLButtonElement>('button');
                      if (first) { event.preventDefault(); first.focus(); }
                    }} />
                  </SearchField>
                </div>
                {searchParksAndAddresses && <p className="ds-meta">{text.parkSearchHelp}</p>}
                {searchParksAndAddresses && <div role="status" className="ds-meta">
                  {parkSearchStatus === 'loading' ? text.parkSearchLoading : parkSearchStatus === 'ready' && !parkSearchResults.length ? text.parkSearchNoMatches : parkSearchStatus === 'failed' ? text.parkSearchFailed : parkSearchStatus === 'rate-limited' ? text.rateLimitReached : connectivity === 'offline' ? text.parkSearchOffline : ''}
                </div>}
                {searchParksAndAddresses && parkSearchStatus === 'failed' && <button type="button" className="ds-btn ds-btn-secondary" onClick={retryParkSearch}>{text.retry}</button>}
                {(parkSearchResults.length > 0 || searchResults.length > 0) && <ul id="park-address-results" ref={addressResultsRef} aria-label={text.homeAddressResults} className="max-h-64 overflow-y-auto overscroll-contain" onKeyDown={event => {
                  if (event.defaultPrevented || isComposingKey(event.nativeEvent) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
                  const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
                  const index = buttons.indexOf(event.target as HTMLButtonElement);
                  if (index < 0) return;
                  event.preventDefault();
                  if (event.key === 'ArrowUp' && index === 0) document.getElementById('park-address')?.focus();
                  else buttons[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
                }}>
                  {parkSearchResults.map(park => <li key={`park-${park.id}`}>
                    <button type="button" onClick={() => {
                      closeAddressModal();
                      setAddressMapTarget([park.latitude, park.longitude]);
                      openParkFromList(park);
                    }} className="map-row flex min-h-[var(--ds-button-size)] w-full items-center gap-3 px-2 py-2 text-left text-sm leading-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current">
                      <MapPinIcon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                      <span className="min-w-0"><span className="block wrap-break-word font-medium">{formatParkName(park.name)}</span><span className="block text-xs text-ink-muted">{[text.navMap, park.country_code].filter(Boolean).join(' · ')}</span></span>
                    </button>
                  </li>)}
                  {searchResults.map(result => <li key={`address-${result.place_id}`}>
                    <button type="button" onClick={() => handleSearchResultSelect(result)} className="map-row min-h-[var(--ds-button-size)] w-full px-2 py-2 text-left text-sm leading-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current">{result.display_name}</button>
                  </li>)}
                </ul>}
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <button type="button" onClick={closeAddressModal} className="ds-btn ds-btn-ghost">{text.homeCancel}</button>
                  <button type="submit" disabled={connectivity === 'offline' || isSearching || !addressQuery.trim()} className="ds-btn ds-btn-primary">{isSearching ? text.homeSearchingAddress : searchParksAndAddresses ? text.parkSearchAddresses : text.search}</button>
                </div>
              </form>
              <p role="status" className="mt-2 text-sm text-ink-muted">{connectivity === 'offline' ? text.connectivityOffline : isSearching ? text.homeSearchingAddress : addressStatus ? text[addressStatus] : ''}</p>
              {addressStatus === 'homeNoAddresses' && !parkSearchResults.length && !searchResults.length && !isSearching && connectivity !== 'offline' && <button type="button" className="ds-btn ds-btn-secondary" onClick={() => { changeAddressQuery(''); document.getElementById('park-address')?.focus(); }}>{text.skateFilterReset}</button>}
            </DialogPanel>
          </div>
        </div>
      </Dialog>

      <Dialog open={pendingSession !== null} onClose={declineIncomingSession} className="relative z-50">
        <div aria-hidden="true" className="workspace-scrim" />
        <div className="ds-dialog-viewport overflow-y-auto md:p-4">
          <div className="flex min-h-full items-end justify-center md:items-center">
            <DialogPanel className="ds-modal w-full max-w-md rounded-t-xl rounded-b-none md:rounded-xl space-y-4">
              <DialogTitle className="ds-h2">{text.skateSessionImportTitle}</DialogTitle>
              <p className="text-sm text-ink-muted">{text.skateSessionImportHelp}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="ds-btn ds-btn-secondary" onClick={declineIncomingSession}>{text.skateSessionKeepCurrent}</button>
                <button type="button" className="ds-btn ds-btn-primary" onClick={acceptIncomingSession}>{text.skateSessionReplace}</button>
              </div>
            </DialogPanel>
          </div>
        </div>
      </Dialog>
      <Dialog open={sessionOpen && pendingSession === null} onClose={() => setSessionOpen(false)} className="relative z-50">
        <div aria-hidden="true" className="workspace-scrim" />
        <div className="ds-dialog-viewport overflow-y-auto md:p-4">
          <div className="flex min-h-full items-end justify-center md:items-center">
            <DialogPanel className="ds-modal w-full max-w-md rounded-t-xl rounded-b-none md:rounded-xl">
              <div className="mb-3 flex items-center justify-between gap-2"><DialogTitle className="ds-h2">{text.skateSession}</DialogTitle><button type="button" aria-label={text.homeClose} className="ds-btn ds-btn-icon ds-btn-ghost" onClick={() => setSessionOpen(false)}><XMarkIcon aria-hidden="true" className="size-4" /></button></div>
              <FeatureErrorBoundary label={text.skateSession}>
                <SessionPlanner stops={sessionStops} onMove={reorderSession} onRemove={id => updateSession(localSkate.state.session.filter(stop => stop !== id))} onClear={() => updateSession([])} onSelectStop={park => {
                  setSessionOpen(false);
                  openParkFromList(park);
                  if (!wide) setSelectedSheetSnap('peek');
                  setAddressMapTarget([park.latitude, park.longitude]);
                }} />
              </FeatureErrorBoundary>
              {localSkate.storageFailed && <p role="status" className="ds-meta mt-2 text-danger">{text.skateStorageFailed}</p>}
            </DialogPanel>
          </div>
        </div>
      </Dialog>
      <Dialog open={isAddParkModalOpen} onClose={() => { if (!submittingPark) closeAddParkModal(); }} className="relative z-50">
        <div aria-hidden="true" className="workspace-scrim" />
        <div className="ds-dialog-viewport overflow-y-auto md:p-4">
          <div className="flex min-h-full items-end justify-center md:items-center">
            <DialogPanel className="ds-modal w-full max-w-md rounded-t-xl rounded-b-none md:rounded-xl">
              <div className="flex items-center justify-between gap-3">
                <DialogTitle className="ds-h2 min-w-0">{text.homeAddPark}</DialogTitle>
                <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.homeClose} disabled={submittingPark} onClick={closeAddParkModal}><XMarkIcon className="size-4" aria-hidden="true" /></button>
              </div>
              <p className="mt-2 text-sm text-ink-muted">{text.homePublicParkApproval}</p>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-xs leading-4 tabular-nums text-ink-muted">{newParkCoords?.lat.toLocaleString(language, { minimumFractionDigits: 4, maximumFractionDigits: 4, useGrouping: false })} · {newParkCoords?.lng.toLocaleString(language, { minimumFractionDigits: 4, maximumFractionDigits: 4, useGrouping: false })}</p>
                <button type="button" disabled={submittingPark} className="ds-btn ds-btn-secondary" onClick={() => {
                  setIsAddParkModalOpen(false);
                  closeParkList();
                  setPickingPark(true);
                }}>{text.homeChangePin}</button>
              </div>
              <form onSubmit={handleAddPark} className="mt-4 space-y-4" aria-busy={submittingPark}>
                <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
                  <label htmlFor="park-website-url">Website URL</label>
                  <input id="park-website-url" name="website_url" ref={parkWebsiteInput} type="text" autoComplete="off" tabIndex={-1} />
                </div>
                <div>
                  <label htmlFor="park-name" className="mb-1 block text-xs font-medium leading-4 text-ink">{text.homeParkNameLabel} <span className="text-danger" aria-hidden="true">*</span></label>
                  <input id="park-name" data-autofocus enterKeyHint="done" autoComplete="off" value={newParkName} onChange={event => { setNewParkName(event.target.value); setSubmissionError(null); }} maxLength={200} required disabled={submittingPark} className="ds-input" />
                </div>
                <CountrySelect id="new-park-country" label={text.homeCountryOptional} value={newParkCountry} onChange={setNewParkCountry} disabled={submittingPark} />
                <SpotDNAEditor value={newParkDNA} onChange={setNewParkDNA} disabled={submittingPark} />
                {parkDraftStorageFailed && <p role="status" className="text-sm text-ink-muted">{text.homeDraftStorageUnavailable}</p>}
                {nearbyParksQuery.isFetching && <p role="status" className="text-sm text-ink-muted">{text.homeCheckingNearbyParks}</p>}
                {(nearbyParksQuery.isError || connectivity === 'offline') && <p role="status" className="text-sm text-ink-muted">{rateLimitedErrorMessage(nearbyParksQuery.error, text.homeNearbyCheckUnavailable)}</p>}
                {nearbyPark && <section aria-label={text.homeNearbyParkWarning} className="space-y-2 border-s-2 border-border ps-3">
                  <p className="text-sm font-medium">{text.homeNearbyParkWarning}</p>
                  <p className="text-sm text-ink-muted">{formatParkName(nearbyPark.park.name)} · {new Intl.NumberFormat(language, { style: 'unit', unit: 'meter', maximumFractionDigits: 0 }).format(nearbyPark.distance)}</p>
                  <button type="button" disabled={submittingPark} className="ds-btn ds-btn-secondary" onClick={() => {
                    closeAddParkModal();
                    selectPark(nearbyPark.park);
                    setAddressMapTarget([nearbyPark.park.latitude, nearbyPark.park.longitude]);
                  }}>{text.homeViewExistingPark}</button>
                </section>}
                {submissionError && <p role="alert" className="rounded-md border border-danger/20 bg-danger-bg p-3 text-xs text-danger">{typeof submissionError === 'string' ? text[submissionError] : submissionError.detail}</p>}
                <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
                  <button type="button" disabled={submittingPark} onClick={discardParkDraft} className="ds-btn ds-btn-ghost">{text.homeDiscardParkDraft}</button>
                  <button type="button" disabled={submittingPark} onClick={closeAddParkModal} className="ds-btn ds-btn-secondary">{parkDraftStorageFailed ? text.homeCloseParkDraft : text.homeSaveDraftClose}</button>
                  <button type="submit" disabled={submittingPark || nearbyParksQuery.isFetching || !newParkName.trim()} className="ds-btn ds-btn-primary">{submittingPark ? text.homeSubmittingPark : text.homeSubmitForReview}</button>
                </div>
              </form>
            </DialogPanel>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
