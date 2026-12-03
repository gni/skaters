import { useLocale } from '@/shared/i18n/locale';

import { lazy, Suspense, useState, useEffect, useRef, useMemo } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { accountDeletionRevision } from '@/shared/privacy/accountDeletion';
import { captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { useDelayedLoading } from '@/shared/ui/useDelayedLoading';
import { useChunkReloadBlocker } from '@/shared/platform/chunkRecovery';
import { useClientUpgradeStatus } from '@/shared/api/useClientUpgradeStatus';
import { LazyContentBoundary } from '@/shared/ui/LazyContentBoundary';
import { foregroundLocation, platformLocks, platformLifecycle, isLocationContextTrusted, isNativePlatformRuntime, getNativeRecordingCapability, holdBrowserRecordingWakeLock } from '@/shared/platform';
import { NativeRideRecorder } from '../components/NativeRideRecorder';
import { createNativeRideClient } from '../nativeRecording';
import { useBlocker } from 'react-router-dom';
import { useAuth } from '@/features/auth';
import * as api from '../index';
import { deleteRideDraft, loadRideDraft, saveRideDraft, RideDraftStorageError } from '../rideDraftStorage';
import type { RideDraftInput } from '../rideDraftStorage';
import { haversineDistancePoints } from '@/shared/utils/distance';
import { isPlausibleTrackPoint, MAX_TRACK_POINTS } from '../trackValidation';
import { GPS_SAMPLE_MAX_AGE_MS as GPS_STALE_MS, GPS_MAX_ACCURACY_METERS } from '@/shared/utils/rideLimits';
import { readRecordingTime, normalizeRideTimestamp, normalizeRideTrackTimestamps } from '../recordingTime';
import type { RecordingClock } from '../recordingTime';
import type { FreeRide, FreeRideSummary, FreeRideCreate, FreeRidePage as SavedRidePage } from '@/shared/api/contracts';
import { RideGpxExport } from '../components/RideGpxExport';

import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog as Dialog } from '@/shared/ui/PlatformDialog';
import { ConfirmationDialog } from '@/shared/ui/ConfirmationDialog';
import { ArrowDownIcon, ArrowPathIcon, CheckIcon, ChevronRightIcon, ClockIcon, MapIcon, MapPinIcon, PlayIcon, SignalIcon, StopIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';

const RideDetailMap = lazy(() =>
    import('../components/RideMaps').then(module => ({
        default: module.RideDetailMap,
    }))
);

const LiveTrackingMap = lazy(() =>
    import('../components/RideMaps').then(module => ({
        default: module.LiveTrackingMap,
    }))
);

const formatDuration = (seconds: number) => {
    const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60).toString().padStart(2, '0');
    const remaining = (total % 60).toString().padStart(2, '0');
    return hours > 0 ? `${hours}:${minutes}:${remaining}` : `${minutes}:${remaining}`;
};
const formatDistance = (meters: number, language: string) => new Intl.NumberFormat(language, { style: 'unit', unit: 'kilometer', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(meters / 1000);
const formatSpeed = (speed: number, language: string) => new Intl.NumberFormat(language, { style: 'unit', unit: 'kilometer-per-hour' }).format(speed);

function mergeRides(previous: FreeRideSummary[], incoming: FreeRideSummary[]) {
    const byId = new Map(previous.map(ride => [ride.id, ride]));
    for (const ride of incoming) byId.set(ride.id, ride);
    return [...byId.values()].sort((a, b) => b.id - a.id);
}
function releaseRecordingResources(
    watch: { current: (() => void) | null },
    timer: { current: number | null },
) {
    if (watch.current !== null) {
        const stopWatching = watch.current;
        watch.current = null;
        stopWatching();
    }
    if (timer.current !== null) {
        window.clearInterval(timer.current);
        timer.current = null;
    }
}

export default function FreeRidePage() {
    const { user, sessionCheckFailed, sessionEpoch } = useAuth();
    if (!user || sessionCheckFailed || sessionEpoch === null) return null;
    return <RideWorkspace key={`${user.id}:${sessionEpoch}`} />;
}

function RideWorkspace() {
    const { language, text } = useLocale();
    const upgradeRequired = useClientUpgradeStatus() === 'required';
    const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
    const historyAuthorized = user !== null && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
    const queryClient = useQueryClient();
    const nativeCapability = getNativeRecordingCapability();
    const nativeClient = useMemo(() => nativeCapability ? createNativeRideClient(nativeCapability.bridge) : null, [nativeCapability]);
    const historyKey = accountQueryKey(user?.id ?? 0, 'rides', 'history');
    const history = useInfiniteQuery({
        queryKey: historyKey,
        queryFn: ({ pageParam, signal }) => {
            if (!user) throw new Error('No authenticated account');
            return api.getUserRides(user.id, pageParam, signal);
        },
        initialPageParam: undefined as string | undefined,
        getNextPageParam: page => page.next_before ?? undefined,
        enabled: historyAuthorized,
        retry: false,
        networkMode: 'always',
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
    });
    const historyData = readableQueryData(history.data, history.error, historyAuthorized);
    const historyFailed = historyAuthorized && history.isError && historyData === undefined;
    const historyStale = historyData !== undefined && history.isError;
    const pastRides = mergeRides([], historyData?.pages.flatMap(page => page.items) ?? []);
    const nextBefore = historyData?.pages.at(-1)?.next_before ?? null;
    const [saveError, setSaveError] = useState<'' | { detail: string } | 'rideSaveFailed'>('');
    const [isSaving, setIsSaving] = useState(false);
    const [rideError, setRideError] = useState<'' | 'rideTrustedHttps' | 'rideBrowserNoLocation' | 'rideLocationBlocked' | 'rideTooFewPoints' | 'rideNativeClockChanged'>('');
    const isLoadingMore = history.isFetchingNextPage;
    const savePending = useRef(false);
    const savePayload = useRef<FreeRideCreate | null>(null);
    const stoppedAt = useRef<number | null>(null);
    const isLoading = history.isPending || (historyFailed && history.isFetching);
    const showHistorySkeleton = useDelayedLoading(historyAuthorized && isLoading);
    const [isRecording, setIsRecording] = useState(false);
    useEffect(() => {
        if (!isRecording || nativeClient) return;
        return holdBrowserRecordingWakeLock();
    }, [isRecording, nativeClient]);
    const [gpsStatus, setGpsStatus] = useState<'waiting' | 'fresh' | 'weak' | 'unavailable' | 'interrupted'>('waiting');
    const lastFixAt = useRef<number | null>(null);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [startTime, setStartTime] = useState<number | null>(null);
    const [{ path, liveDistance, rejectedPoints = 0 }, setTrack] = useState<{ path: [number, number, number][]; liveDistance: number; rejectedPoints?: number }>({ path: [], liveDistance: 0 });
    const [liveDuration, setLiveDuration] = useState(0);
    const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
    const [rideTitle, setRideTitle] = useState('');
    const [selectedRideId, setSelectedRideId] = useState<number | null>(null);
    const [renameTitle, setRenameTitle] = useState<string | null>(null);
    const [confirmRideDelete, setConfirmRideDelete] = useState(false);
    const [rideMutation, setRideMutation] = useState<'rename' | 'delete' | null>(null);
    const [rideMutationError, setRideMutationError] = useState('');
    const [rideDeleted, setRideDeleted] = useState(false);
    const rideMutationLock = useRef(false);
    const restoreHistoryFocus = useRef(false);
    const historyHeading = useRef<HTMLHeadingElement>(null);
    const detailKey = accountQueryKey(user?.id ?? 0, 'rides', 'detail', selectedRideId);
    const detail = useQuery({
        queryKey: detailKey,
        queryFn: ({ signal }) => {
            if (!user || selectedRideId === null) throw new Error('No ride selected');
            return api.getUserRide(selectedRideId, user.id, signal);
        },
        enabled: historyAuthorized && !historyFailed && selectedRideId !== null,
        retry: false,
        networkMode: 'always',
        gcTime: 0,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
    });
    const selectedRide = selectedRideId !== null ? readableQueryData(detail.data, detail.error, historyAuthorized && !historyFailed) ?? null : null;
    const openingRide = historyAuthorized && selectedRideId !== null && detail.isFetching && !selectedRide ? selectedRideId : null;
    const historyError = !historyAuthorized ? '' : historyFailed ? 'rideHistoryFailed' : history.isFetchNextPageError ? 'rideMoreFailed' : selectedRideId !== null && detail.isError && !selectedRide ? 'rideDetailFailed' : '';
    const [backgroundStopped, setBackgroundStopped] = useState(false);
    const watchIdRef = useRef<(() => void) | null>(null);
    const timerIdRef = useRef<number | null>(null);
    const recordingClockRef = useRef<RecordingClock | null>(null);

    const [draftReady, setDraftReady] = useState(false);
    const [draftLockState, setDraftLockState] = useState<'idle' | 'waiting' | 'failed'>('idle');
    const [draftStorageFailed, setDraftStorageFailed] = useState<boolean | 'conflict'>(false);
    const draftIdRef = useRef<string | null>(null);
    const draftSnapshotRef = useRef<RideDraftInput | null>(null);
    const draftUserIdRef = useRef<number | null>(null);
    const draftWriteRef = useRef<Promise<void>>(Promise.resolve());
    const draftOperationRef = useRef<Promise<void>>(Promise.resolve());
    const draftDeletingRef = useRef<string | null>(null);
    const draftRevisionRef = useRef(0);
    const draftSessionRef = useRef(0);
    const skipDraftWriteRef = useRef(false);
    const deletionRevision = useRef(user ? accountDeletionRevision(user.id) : 0);

    const queueDraftSave = (draft: RideDraftInput) => {
        if (draftDeletingRef.current === draft.clientRideId) return draftWriteRef.current;
        const session = draftSessionRef.current;

        const write = draftWriteRef.current
            .catch(() => undefined)
            .then(async () => {
                if (
                    session !== draftSessionRef.current ||
                    draftUserIdRef.current !== draft.userId ||
                    draftIdRef.current !== draft.clientRideId
                ) {
                    return;
                }

                await saveRideDraft(draft, () => accountDeletionRevision(draft.userId) === deletionRevision.current);

                if (
                    session === draftSessionRef.current &&
                    draftIdRef.current === draft.clientRideId
                ) {
                    setDraftStorageFailed(false);
                }
            })
            .catch((error: unknown) => {
                if (
                    session === draftSessionRef.current &&
                    draftUserIdRef.current === draft.userId &&
                    draftIdRef.current === draft.clientRideId
                ) {
                    setDraftStorageFailed(error instanceof RideDraftStorageError && error.code === 'conflict' ? 'conflict' : true);
                }
            });

        draftWriteRef.current = write;
        return write;
    };

    const queueDraftDelete = (
        accountId: number,
        clientRideId: string,
    ) => {
        const session = draftSessionRef.current;

        const deletion = draftWriteRef.current
            .catch(() => undefined)
            .then(async () => {
                if (
                    session !== draftSessionRef.current ||
                    draftUserIdRef.current !== accountId
                ) {
                    return false;
                }

                await deleteRideDraft(accountId, clientRideId);
                return true;
            })
            .then(deleted => {
                if (deleted && session === draftSessionRef.current) {
                    setDraftStorageFailed(false);
                }
                return deleted;
            })
            .catch(() => {
                if (session === draftSessionRef.current) {
                    setDraftStorageFailed(true);
                }
                return false;
            });

        draftWriteRef.current = deletion.then(() => undefined);
        return deletion;
    };

    const hasDraft = !isRecording && stoppedAt.current !== null && path.length >= 2;
    // A recording may start before its state update commits. Protect the entire mounted workspace.
    useChunkReloadBlocker(true);
    const navigation = useBlocker(({ currentLocation, nextLocation }) =>
        Boolean(user) && (rideMutationLock.current || savePending.current || isRecording || hasDraft) && currentLocation.pathname !== nextLocation.pathname,
    );

    useEffect(() => {
        if (navigation.state !== 'blocked') return;
        if (rideMutationLock.current || savePending.current) {
            navigation.reset();
            return;
        }
        if (!isRecording && !hasDraft) navigation.proceed();
    }, [navigation, isRecording, hasDraft]);

    const leaveMessage = isRecording ? text.rideLeaveRecording : text.rideLeaveDraft;
    const leaveRecoveryNote = draftStorageFailed || path.length < 2
        ? text.rideLeaveRecoveryUnavailable
        : text.rideLeaveRecoveryNote;

    
    const userId = user?.id;

    useEffect(() => {
        let active = true;
        const session = ++draftSessionRef.current;

        draftUserIdRef.current = null;
        draftSnapshotRef.current = null;
        draftIdRef.current = null;
        draftRevisionRef.current = 0;
        skipDraftWriteRef.current = false;
        setDraftStorageFailed(false);
        savePayload.current = null;
        stoppedAt.current = null;

        recordingClockRef.current = null;
        releaseRecordingResources(watchIdRef, timerIdRef);
        lastFixAt.current = null;

        setDraftReady(false);
        setDraftLockState('idle');
        setIsRecording(false);
        setStartTime(null);
        setTrack({ path: [], liveDistance: 0 });
        setLiveDuration(0);
        setRideTitle('');
        setGpsStatus('waiting');
        setIsSaveModalOpen(false);
        setConfirmDiscard(false);
        setSaveError('');

        if (userId === undefined) {
            setDraftReady(true);
            return () => {
                active = false;
            };
        }

        const restoreDraft = () => loadRideDraft(userId)
            .then(draft => {
                if (!active || session !== draftSessionRef.current || draft === null) return;

                const recoveredStoppedAt =
                    draft.stoppedAt ?? draft.path[draft.path.length - 1][2];

                const recoveredDistance = draft.path.slice(1).reduce(
                    (distance, point, index) => {
                        const previous = draft.path[index];
                        return distance + haversineDistancePoints(
                            previous[0],
                            previous[1],
                            point[0],
                            point[1],
                        );
                    },
                    0,
                );

                draftIdRef.current = draft.clientRideId;
                draftRevisionRef.current = draft.revision ?? 0;
                stoppedAt.current = recoveredStoppedAt;
                skipDraftWriteRef.current = true;

                setStartTime(draft.startedAt);
                setTrack({
                    path: draft.path,
                    liveDistance: recoveredDistance,
                });
                setLiveDuration(
                    Math.max(
                        0,
                        Math.floor((recoveredStoppedAt - draft.startedAt) / 1000),
                    ),
                );
                setRideTitle(draft.title);
                setGpsStatus('interrupted');
                setIsSaveModalOpen(true);
            })
            .catch(() => {
                if (active && session === draftSessionRef.current) {
                    setDraftStorageFailed(true);
                }
            })
            .finally(() => {
                if (active && session === draftSessionRef.current) {
                    draftUserIdRef.current = userId;
                    setDraftReady(true);
                }
            });

        const lockRequest = new AbortController();
        let releaseLock: () => void = () => {};
        const lockReleased = new Promise<void>(resolve => {
            releaseLock = resolve;
        });

        if (!platformLocks.isAvailable()) {
            // Retain IndexedDB recovery on browsers without Web Locks.
            void restoreDraft();
        } else {
            setDraftLockState('waiting');
            void platformLocks.requestExclusive(
                `skaters:ride-draft:${userId}`,
                async () => {
                    if (!active || session !== draftSessionRef.current) return;
                    setDraftLockState('idle');
                    await restoreDraft();
                    await lockReleased;
                },
                lockRequest.signal,
            ).catch(() => {
                if (!active || session !== draftSessionRef.current) return;
                setDraftLockState('failed');
                setDraftReady(false);
            });
        }

        return () => {
            active = false;
            lockRequest.abort();
            // Let recording cleanup enqueue its final snapshot before releasing
            // exclusive access to the next workspace.
            queueMicrotask(() => {
                void draftOperationRef.current
                    .then(() => draftWriteRef.current)
                    .then(releaseLock, releaseLock);
            });
        };
    }, [userId]);



    useEffect(() => {
        if (
            !draftReady ||
            userId === undefined ||
            draftUserIdRef.current !== userId ||
            startTime === null ||
            draftIdRef.current === null ||
            path.length < 2
        ) {
            draftSnapshotRef.current = null;
            return;
        }

        const snapshot: RideDraftInput = {
            userId,
            clientRideId: draftIdRef.current,
            startedAt: startTime,
            stoppedAt: stoppedAt.current,
            title: rideTitle,
            path,
            revision: ++draftRevisionRef.current,
        };

        draftSnapshotRef.current = snapshot;

        if (!isRecording) {
            if (skipDraftWriteRef.current) {
                skipDraftWriteRef.current = false;
                return;
            }

            queueDraftSave(snapshot);
        }
    }, [draftReady, userId, startTime, path, rideTitle, isRecording]);

    useEffect(() => {
        if (!draftReady || userId === undefined || !isRecording) return;

        const persist = () => {
            const snapshot = draftSnapshotRef.current;
            if (snapshot && snapshot.userId === userId) {
                queueDraftSave(snapshot);
            }
        };

        persist();

        const interval = window.setInterval(persist, 5000);
        const onPageHide = () => persist();
        const onVisibilityChange = () => {
            if (platformLifecycle.isHidden()) persist();
        };

        const unsubscribePageHide = platformLifecycle.onPageHide(onPageHide);
        const unsubscribeVisibility = platformLifecycle.onVisibilityChange(onVisibilityChange);

        return () => {
            window.clearInterval(interval);
            unsubscribePageHide();
            unsubscribeVisibility();
            persist();
        };
    }, [draftReady, userId, isRecording]);

    const loadMore = async () => {
        if (!historyAuthorized || !userId || !historyData || !history.hasNextPage || history.isFetching) return;
        await history.fetchNextPage({ cancelRefetch: false });
    };

    const openRide = async (id: number) => {
        if (!historyAuthorized || historyFailed || rideMutationLock.current) return;
        setRideDeleted(false);
        setRenameTitle(null);
        setConfirmRideDelete(false);
        setRideMutationError('');
        if (selectedRideId === id) await detail.refetch();
        else setSelectedRideId(id);
    };

    function closeRideDetail() {
        if (rideMutationLock.current) return;
        setRenameTitle(null);
        setConfirmRideDelete(false);
        setRideMutationError('');
        setSelectedRideId(null);
    }

    useEffect(() => {
        if (selectedRideId !== null || !restoreHistoryFocus.current) return;
        restoreHistoryFocus.current = false;
        const frame = window.requestAnimationFrame(() => historyHeading.current?.focus());
        return () => window.cancelAnimationFrame(frame);
    }, [selectedRideId]);

    async function manageSavedRide(operation: 'rename' | 'delete') {
        if (!user || !historyAuthorized || sessionEpoch !== getSessionGeneration() || !selectedRide || rideMutationLock.current || savePending.current || (operation === 'rename' && renameTitle === null)) return;
        const rideId = selectedRide.id;
        const title = renameTitle?.trim() || null;
        const checkSession = captureSessionGeneration();
        rideMutationLock.current = true;
        setRideMutation(operation);
        setRideMutationError('');
        try {
            checkSession();
            await Promise.all([
                queryClient.cancelQueries({ queryKey: historyKey, exact: true }),
                queryClient.cancelQueries({ queryKey: detailKey, exact: true }),
            ]);
            checkSession();
            if (operation === 'rename') {
                const updated = await api.renameSavedRide(rideId, user.id, title);
                await Promise.all([
                    queryClient.cancelQueries({ queryKey: historyKey, exact: true }),
                    queryClient.cancelQueries({ queryKey: detailKey, exact: true }),
                ]);
                checkSession();
                queryClient.setQueryData<FreeRide>(detailKey, previous => previous ? { ...previous, ...updated } : previous);
                queryClient.setQueryData<InfiniteData<SavedRidePage, string | undefined>>(historyKey, previous => previous ? {
                    ...previous, pages: previous.pages.map(page => ({ ...page, items: page.items.map(ride => ride.id === rideId ? updated : ride) })),
                } : previous);
                setRenameTitle(null);
            } else {
                await api.deleteSavedRide(rideId);
                await Promise.all([
                    queryClient.cancelQueries({ queryKey: historyKey, exact: true }),
                    queryClient.cancelQueries({ queryKey: detailKey, exact: true }),
                ]);
                checkSession();
                queryClient.setQueryData<InfiniteData<SavedRidePage, string | undefined>>(historyKey, previous => previous ? {
                    ...previous, pages: previous.pages.map(page => ({ ...page, items: page.items.filter(ride => ride.id !== rideId) })),
                } : previous);
                setConfirmRideDelete(false);
                setRenameTitle(null);
                restoreHistoryFocus.current = true;
                setSelectedRideId(null);
                queryClient.removeQueries({ queryKey: detailKey, exact: true });
                setRideDeleted(true);
            }
            void queryClient.invalidateQueries({ queryKey: historyKey, exact: true });
        } catch (error) {
            try {
                checkSession();
                setRideMutationError(rateLimitedErrorMessage(error, operation === 'rename' ? text.rideRenameFailed : text.rideDeleteFailed));
                setConfirmRideDelete(false);
                void queryClient.invalidateQueries({ queryKey: historyKey, exact: true });
                void queryClient.invalidateQueries({ queryKey: detailKey, exact: true });
            } catch { /* Do not reconcile private state after a session change. */ }
        } finally {
            rideMutationLock.current = false;
            setRideMutation(null);
        }
    }

    useEffect(() => () => {
        recordingClockRef.current = null;
        releaseRecordingResources(watchIdRef, timerIdRef);
    }, []);

    useEffect(() => {
        if (!isRecording && !hasDraft) return;
        function warnBeforeLeaving(event: BeforeUnloadEvent) {
            event.preventDefault();
            event.returnValue = '';
        }
        window.addEventListener('beforeunload', warnBeforeLeaving);
        return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
    }, [isRecording, hasDraft]);

    useEffect(() => {
        if (!isRecording) return;
        function onVisibilityChange() {
            if (platformLifecycle.isHidden() || lastFixAt.current === null || Date.now() - lastFixAt.current >= GPS_STALE_MS) {
                setGpsStatus('interrupted');
            }
        }
        return platformLifecycle.onVisibilityChange(onVisibilityChange);
    }, [isRecording]);

    const stopForClockChange = (clock: RecordingClock) => {
        if (recordingClockRef.current !== clock) return;
        stoppedAt.current = clock.lastValidWall;
        recordingClockRef.current = null;
        releaseRecordingResources(watchIdRef, timerIdRef);
        setLiveDuration(Math.max(0, Math.floor((clock.lastValidWall - clock.wallAnchor) / 1000)));
        setGpsStatus('interrupted');
        setIsRecording(false);
        setRideError('rideNativeClockChanged');
    };

    const startRecording = () => {
        // When available, native recording is the sole engine for new rides.
        // IndexedDB remains accessible only to recover older drafts.
        if (nativeClient || upgradeRequired) return;
        if (isRecording || hasDraft || savePending.current || !draftReady || draftLockState !== 'idle' || draftStorageFailed || watchIdRef.current !== null || timerIdRef.current !== null) return;
        if (!isLocationContextTrusted() || !foregroundLocation.isAvailable()) {
            setRideError(!isLocationContextTrusted() ? 'rideTrustedHttps' : 'rideBrowserNoLocation');
            return;
        }
        setBackgroundStopped(false);
        setRideError('');
        setSaveError('');
        const recordingId = crypto.randomUUID();
        draftIdRef.current = recordingId;
        draftRevisionRef.current = 0;
        draftSnapshotRef.current = null;
        skipDraftWriteRef.current = false;
        savePayload.current = null;
        stoppedAt.current = null;
        lastFixAt.current = null;
        setGpsStatus('waiting');
        setIsRecording(true);
        const startedAt = Date.now();
        const clock: RecordingClock = {
            wallAnchor: startedAt,
            monotonicAnchor: performance.now(),
            lastValidWall: startedAt,
        };
        recordingClockRef.current = clock;
        setStartTime(startedAt);
        setTrack({ path: [], liveDistance: 0 });
        setLiveDuration(0);
        timerIdRef.current = window.setInterval(() => {
            if (recordingClockRef.current !== clock || draftIdRef.current !== recordingId || timerIdRef.current === null) return;
            const now = readRecordingTime(clock);
            if (now === null) {
                stopForClockChange(clock);
                return;
            }
            setLiveDuration(Math.max(0, Math.floor((now - startedAt) / 1000)));
            if (now - (lastFixAt.current ?? startedAt) >= GPS_STALE_MS) {
                setGpsStatus(status => status === 'fresh' || status === 'waiting' ? 'interrupted' : status);
            }
        }, 1000);
        const geoOptions: PositionOptions = { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 };
        watchIdRef.current = foregroundLocation.watchPosition(
            (pos) => {
                if (recordingClockRef.current !== clock || watchIdRef.current === null || draftIdRef.current !== recordingId) return;
                const now = readRecordingTime(clock);
                if (now === null) {
                    stopForClockChange(clock);
                    return;
                }
                const { latitude, longitude, accuracy } = pos.coords;
                if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > GPS_MAX_ACCURACY_METERS || !Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
                    setGpsStatus('weak');
                    return;
                }
                const recordedAt = normalizeRideTimestamp(pos.timestamp);
                if (recordedAt === null || recordedAt < startedAt || recordedAt > now || now - recordedAt >= GPS_STALE_MS) return;
                lastFixAt.current = now;
                setGpsStatus(platformLifecycle.isHidden() ? 'interrupted' : 'fresh');
                const point: [number, number, number] = [latitude, longitude, recordedAt];
                setTrack(previous => {
                    if (previous.path.length >= MAX_TRACK_POINTS) return previous;
                    const last = previous.path[previous.path.length - 1];
                    if (last && point[2] <= last[2]) return previous;
                    const segment = last ? haversineDistancePoints(last[0], last[1], point[0], point[1]) : 0;
                    if (!isPlausibleTrackPoint(previous.path, point, previous.liveDistance, segment)) {
                        return { ...previous, rejectedPoints: (previous.rejectedPoints ?? 0) + 1 };
                    }
                    return { ...previous, path: [...previous.path, point], liveDistance: previous.liveDistance + segment };
                });
            },
            error => {
                if (recordingClockRef.current !== clock || watchIdRef.current === null || draftIdRef.current !== recordingId) return;
                const now = readRecordingTime(clock);
                if (now === null) {
                    stopForClockChange(clock);
                    return;
                }
                if (error.code === 1) {
                    releaseRecordingResources(watchIdRef, timerIdRef);
                    stoppedAt.current = now;
                    recordingClockRef.current = null;
                    setLiveDuration(Math.max(0, Math.floor((stoppedAt.current - startedAt) / 1000)));
                    setIsRecording(false);
                    setRideError('rideLocationBlocked');
                } else {
                    setGpsStatus('unavailable');
                }
            },
            geoOptions
        );
    };

    const stopRecording = () => {
        const clock = recordingClockRef.current;
        if (!isRecording || clock === null || timerIdRef.current === null) return;
        const now = readRecordingTime(clock);
        if (now === null) {
            stopForClockChange(clock);
            return;
        }
        stoppedAt.current = now;
        recordingClockRef.current = null;
        if (startTime !== null) setLiveDuration(Math.max(0, Math.floor((stoppedAt.current - startTime) / 1000)));
        setIsRecording(false);
        releaseRecordingResources(watchIdRef, timerIdRef);
        if (path.length > 1) setIsSaveModalOpen(true);
        else setRideError('rideTooFewPoints');
    };
    
    useEffect(() => {
        if (!isRecording || startTime === null || !isNativePlatformRuntime()) return;
        return platformLifecycle.onPageHide(() => {
            if (watchIdRef.current === null && timerIdRef.current === null) return;
            const endedAt = path[path.length - 1]?.[2] ?? startTime;
            recordingClockRef.current = null;
            stoppedAt.current = endedAt;
            releaseRecordingResources(watchIdRef, timerIdRef);
            setLiveDuration(Math.max(0, Math.floor((endedAt - startTime) / 1000)));
            setGpsStatus('interrupted');
            setIsRecording(false);
            setBackgroundStopped(true);
            const snapshot = draftSnapshotRef.current;
            if (snapshot && snapshot.clientRideId === draftIdRef.current) {
                const finalSnapshot = { ...snapshot, stoppedAt: endedAt, revision: ++draftRevisionRef.current };
                draftSnapshotRef.current = finalSnapshot;
                queueDraftSave(finalSnapshot);
            }
            if (path.length > 1) setIsSaveModalOpen(true);
            else setRideError('rideTooFewPoints');
        });
    }, [isRecording, startTime, path]);

    useEffect(() => {
        if (!isRecording || startTime === null || path.length < MAX_TRACK_POINTS) return;

        const lastPoint = path[path.length - 1];
        recordingClockRef.current = null;
        stoppedAt.current = lastPoint[2];
        releaseRecordingResources(watchIdRef, timerIdRef);
        setLiveDuration(Math.max(0, Math.floor((lastPoint[2] - startTime) / 1000)));
        setIsRecording(false);
        setIsSaveModalOpen(true);
    }, [isRecording, startTime, path]);

    async function clearDraft(): Promise<boolean> {
        const clientRideId = draftIdRef.current;
        const session = draftSessionRef.current;
        if (userId === undefined || clientRideId === null) return false;

        draftDeletingRef.current = clientRideId;
        let deleted: boolean;
        try {
            deleted = await queueDraftDelete(userId, clientRideId);
        } finally {
            if (draftDeletingRef.current === clientRideId) draftDeletingRef.current = null;
        }
        if (!deleted || session !== draftSessionRef.current || draftIdRef.current !== clientRideId) return false;

        setBackgroundStopped(false);
        draftSnapshotRef.current = null;
        draftIdRef.current = null;
        skipDraftWriteRef.current = false;
        savePayload.current = null;
        stoppedAt.current = null;
        setStartTime(null);
        setTrack({ path: [], liveDistance: 0 });
        setLiveDuration(0);
        setRideTitle('');
        setSaveError('');
        setConfirmDiscard(false);
        setIsSaveModalOpen(false);
        return true;
    }

    function beginDraftOperation() {
        savePending.current = true;
        setIsSaving(true);
        let releaseOperation: () => void = () => {};
        draftOperationRef.current = new Promise<void>(resolve => {
            releaseOperation = resolve;
        });
        return () => {
            savePending.current = false;
            setIsSaving(false);
            releaseOperation();
        };
    }

    async function discardDraft() {
        if (savePending.current) return;
        const finish = beginDraftOperation();
        setSaveError('');
        try {
            if (!await clearDraft()) {
                setSaveError({ detail: text.rideDiscardFailed });
            }
        } finally {
            finish();
        }
    }

    const handleSaveRide = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!user || !startTime || stoppedAt.current === null || path.length < 2 || savePending.current) return;
        const uploadPath = savePayload.current?.path_data ?? normalizeRideTrackTimestamps(path);
        if (uploadPath === null) {
            setSaveError({ detail: text.rideTimestampConflict });
            return;
        }
        const finish = beginDraftOperation();
        setSaveError('');
        let payload: FreeRideCreate | undefined;
        try {
            payload = savePayload.current ??= {
                client_ride_id: draftIdRef.current ?? (draftIdRef.current = crypto.randomUUID()),
                title: rideTitle.trim() || text.rideDefaultName.replace('{date}', () => new Date(startTime).toLocaleString(language)),
                start_time: new Date(startTime).toISOString(),
                end_time: new Date(stoppedAt.current).toISOString(),
                path_data: uploadPath,
            };
            const checkSession = captureSessionGeneration();
            await api.saveFreeRide(payload, user.id);
            checkSession();
            if (savePayload.current === payload && !await clearDraft()) {
                setSaveError({ detail: text.rideSavedCleanupFailed });
            }
            await queryClient.cancelQueries({ queryKey: historyKey, exact: true });
            checkSession();
            await queryClient.invalidateQueries({ queryKey: historyKey, exact: true });
        } catch (error) {
            if (payload === undefined || savePayload.current === payload) {
                setSaveError(error instanceof Error && error.message ? { detail: error.message } : 'rideSaveFailed');
            }
        } finally {
            finish();
        }
    };

    const recorderStatus = {
        waiting: text.rideGpsWaiting,
        fresh: text.rideGpsRecording,
        weak: text.rideGpsWeak,
        unavailable: text.rideGpsUnavailable,
        interrupted: text.rideGpsInterrupted,
    }[gpsStatus];
    const recordingUnavailable = !isLocationContextTrusted() ? 'rideTrustedHttps' : !foregroundLocation.isAvailable() ? 'rideBrowserNoLocation' : null;

    return (
        <section aria-labelledby="free-ride-title" className={isRecording ? "ds-container ds-ride-live" : "ds-container space-y-6"}>
            {navigation.state === 'blocked' && !rideMutationLock.current && !savePending.current && (isRecording || hasDraft) && <ConfirmationDialog open title={text.rideLeavePage} message={`${leaveMessage}\n\n${leaveRecoveryNote}`} confirmLabel={text.rideLeavePage} destructive onCancel={() => navigation.reset()} onConfirm={() => {
                if (rideMutationLock.current || savePending.current) navigation.reset();
                else navigation.proceed();
            }} />}
            <header className={isRecording ? "sr-only" : undefined}><h1 id="free-ride-title" className="ds-page-title">{text.navRide}</h1></header>
            {nativeClient && nativeCapability && (
                <NativeRideRecorder
                    client={nativeClient}
                    requestPermissions={nativeCapability.requestPermissions}
                    allowStart={!upgradeRequired && draftReady && draftLockState === 'idle' && !draftStorageFailed && draftIdRef.current === null && !isSaving}
                    onSaved={() => { void queryClient.invalidateQueries({ queryKey: historyKey, exact: true }); }}
                />
            )}
            {nativeClient && !hasDraft && (draftStorageFailed || draftLockState === 'failed') && (
                <p role="alert" className="ds-alert">{draftLockState === 'failed' ? text.rideDraftLockFailed : text.rideDraftStorageFailed}</p>
            )}
            {(!nativeClient || hasDraft) && (
            <section aria-labelledby="ride-recorder-title" className={`ds-ride-recorder space-y-4 ${isRecording ? 'ds-ride-recorder--active' : hasDraft ? 'ds-ride-recorder--draft' : 'ds-ride-recorder--idle'}`}>
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                        <h2 id="ride-recorder-title" className="ds-ride-heading">{isRecording ? text.rideRecording : hasDraft ? text.rideUnsaved : text.rideRecord}</h2>
                        <p className="ds-body-text mt-1 max-w-prose text-ink-muted">{isRecording ? text.rideRecordingHelp : backgroundStopped ? text.rideBackgroundStopped : hasDraft ? text.rideUnsavedHelp : recordingUnavailable ? text[recordingUnavailable] : text.rideRecordHelp}</p>
                    </div>
                    {isRecording ? (
                        <button type="button" onClick={stopRecording} className="ds-btn ds-btn-danger ds-ride-action w-full shrink-0 sm:w-auto"><StopIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideStopRecording}</button>
                    ) : hasDraft ? (
                        <button type="button" onClick={() => setIsSaveModalOpen(true)} className="ds-btn ds-btn-primary ds-ride-action w-full shrink-0 sm:w-auto" disabled={isSaving}><MapIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideReview}</button>
                    ) : (
                        <button type="button" onClick={startRecording} className="ds-btn ds-btn-primary ds-ride-action w-full shrink-0 sm:w-auto" disabled={upgradeRequired || isSaving || !draftReady || draftLockState !== 'idle' || Boolean(draftStorageFailed) || recordingUnavailable !== null}><PlayIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideStartRecording}</button>
                    )}
                </div>
                <p role="status" className={isRecording ? 'ds-ride-status flex items-start gap-2 text-sm text-ink-muted' : 'sr-only'}>
                    {isRecording && <>
                        <SignalIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        <span>
                            <span className="block">{path.length >= MAX_TRACK_POINTS ? text.ridePointLimit : gpsStatus === 'fresh' ? text.rideGpsAcquired : recorderStatus}</span>
                            {path.length < MAX_TRACK_POINTS && <span className="mt-1 block">{path.length === 0 ? text.rideWaitingToSave : path.length === 1 ? text.rideNeedsAnotherPoint : text.rideReadyToSave}</span>}
                        </span>
                    </>}
                </p>
                {rideError && <p role="alert" className="ds-alert">{text[rideError]}</p>}
                {draftLockState === 'waiting' && <p role="status" className="text-sm text-ink-muted">{text.rideDraftLockWaiting}</p>}
                {draftLockState === 'failed' && <p role="alert" className="ds-alert">{text.rideDraftLockFailed}</p>}
                {(isRecording || hasDraft) && rejectedPoints > 0 && <p role="status" className="text-sm text-ink-muted">{text.rideGpsOutliersSkipped}</p>}
                {draftStorageFailed && (
                    <p role="alert" className="ds-alert">
                        {draftStorageFailed === 'conflict' ? text.rideDraftConflict : text.rideDraftStorageFailed}
                    </p>
                )}
                {(isRecording || hasDraft) && (
                    <dl className="ds-ride-readout grid grid-cols-2 gap-3 tabular-nums">
                        <div className="min-w-0"><dt className="flex items-center gap-2 text-sm text-ink-muted"><MapPinIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideDistance}</dt><dd className="mt-2 tabular-nums">{formatDistance(liveDistance, language)}</dd></div>
                        <div className="min-w-0"><dt className="flex items-center gap-2 text-sm text-ink-muted"><ClockIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideElapsed}</dt><dd className="mt-2 tabular-nums">{formatDuration(liveDuration)}</dd></div>
                    </dl>
                )}
                {isRecording && (
    <div className="ds-ride-map">
        <Suspense fallback={<div className="h-full w-full bg-secondary" aria-hidden="true" />}>
            <LazyContentBoundary><LiveTrackingMap path={path} /></LazyContentBoundary>
        </Suspense>
    </div>
)}
            </section>
            )}
            {!isRecording && (
            <section aria-labelledby="saved-rides-title" hidden={isRecording} className="ds-saved-rides space-y-4">
                <h2 id="saved-rides-title" ref={historyHeading} tabIndex={-1} className="ds-h2">{text.rideSavedRides}</h2>
                {rideDeleted && <p role="status" className="ds-meta">{text.rideDeleted}</p>}
                {!historyAuthorized && <p role="status" className="ds-meta">{text.refreshSessionRequired}</p>}
                <RefreshNotice refreshing={historyData !== undefined && history.isRefetching} stale={historyStale} error={history.error} onRetry={() => void history.refetch()} />
                {historyError && <div className="ds-alert flex flex-wrap items-center justify-between gap-3">
                    <p role="alert" className="text-sm text-danger">{rateLimitedErrorMessage(historyError === 'rideDetailFailed' ? detail.error : history.error, text[historyError])}</p>
                    {historyError === 'rideHistoryFailed' && <button type="button" className="ds-btn ds-btn-secondary" disabled={history.isFetching} onClick={() => { void history.refetch(); }}><ArrowPathIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideRetryHistory}</button>}
                    {historyError === 'rideDetailFailed' && <button type="button" className="ds-btn ds-btn-secondary" disabled={detail.isFetching} onClick={() => void detail.refetch()}>{text.retry}</button>}
                </div>}
                {openingRide !== null && <p role="status" className="text-sm text-ink-muted">{text.rideOpening}</p>}
                {!historyAuthorized ? null : isLoading ? <>
                    <p role="status" className="sr-only">{text.rideLoading}</p>
                    <ul aria-hidden="true" className="ds-settings-group" data-loading-placeholder={showHistorySkeleton ? undefined : 'waiting'}>
                        {Array.from({ length: 4 }, (_, index) => <li key={index}>
                            <div className="ds-ride-history-row grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(15rem,45%)_auto] sm:gap-4 sm:px-3">
                                <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-3"><span className="ds-skeleton size-4 shrink-0" /><span className="grid min-w-0 flex-1 gap-2"><span className="ds-skeleton h-4 w-3/4" /><span className="ds-skeleton h-3 w-1/2" /></span></span>
                                <span className="col-start-1 row-start-2 grid min-w-0 grid-cols-3 gap-2 sm:col-start-2 sm:row-start-1">{Array.from({ length: 3 }, (_, metric) => <span key={metric} className="grid gap-2 sm:justify-items-end"><span className="ds-skeleton h-3 w-3/4" /><span className="ds-skeleton h-4 w-1/2" /></span>)}</span>
                                <span className="ds-skeleton col-start-2 row-span-2 row-start-1 size-4 shrink-0 sm:col-start-3 sm:row-span-1" />
                            </div>
                        </li>)}
                    </ul>
                </> : pastRides.length === 0 ? (
                    !historyError && !historyStale && nextBefore === null && <div className="ds-empty-state">
                        <p className="text-sm font-medium">{text.rideNoSavedRides}</p>
                        <p className="mt-1 text-sm text-ink-muted">{text.rideSavedHelp}</p>
                    </div>
                ) : (
                    <ul className="ds-settings-group">
                        {pastRides.map(ride => <li key={ride.id}>
                            <button type="button" onClick={() => void openRide(ride.id)} className="ds-ride-history-row grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-4 text-start sm:grid-cols-[minmax(0,1fr)_minmax(15rem,45%)_auto] sm:gap-4 sm:px-3" aria-haspopup="dialog">
                                <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-3">
                                    <MapIcon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                                    <span className="min-w-0 flex-1">
                                        <span className="block wrap-break-word font-semibold">{ride.title || text.rideUntitled}</span>
                                        <time className="ds-meta block" dateTime={ride.start_time}>{new Date(ride.start_time).toLocaleString(language)}</time>
                                    </span>
                                </span>
                                <span className="ds-ride-history-metrics col-start-1 row-start-2 grid min-w-0 grid-cols-3 gap-2 tabular-nums sm:col-start-2 sm:row-start-1 sm:text-end">
                                    <span className="min-w-0"><span className="ds-meta block">{text.rideDistance}</span><span className="ds-body-text block">{formatDistance(ride.distance_meters, language)}</span></span>
                                    <span className="min-w-0"><span className="ds-meta block">{text.rideDuration}</span><span className="ds-body-text block">{formatDuration(ride.duration_seconds)}</span></span>
                                    <span className="min-w-0"><span className="ds-meta block">{text.rideAvgSpeed}</span><span className="ds-body-text block">{formatSpeed(ride.average_speed_kmh, language)}</span></span>
                                </span>
                                <ChevronRightIcon className="col-start-2 row-span-2 row-start-1 size-4 shrink-0 text-ink-muted sm:col-start-3 sm:row-span-1" aria-hidden="true" />
                            </button>
                        </li>)}
                    </ul>
                )}
                {nextBefore !== null && <button type="button" className="ds-btn ds-btn-secondary" disabled={history.isFetching || !historyAuthorized} onClick={() => void loadMore()}><ArrowDownIcon className="size-4 shrink-0" aria-hidden="true" />{isLoadingMore ? text.rideLoading : text.rideLoadMore}</button>}
            </section>
            )}

            {selectedRide && (
                <Dialog open={true} className="relative z-50" onClose={closeRideDetail}>
                    <div aria-hidden="true" className="workspace-scrim" />
                    <div className="ds-dialog-viewport overflow-y-auto"><div className="flex min-h-full">
                        <DialogPanel className="ds-modal ds-ride-screen">
                            <div className="flex items-start justify-between gap-3">
                                <DialogTitle className="ds-h2 min-w-0 wrap-break-word">{selectedRide.title || text.rideUntitled}</DialogTitle>
                                <button type="button" aria-label={text.homeClose} className="ds-btn ds-btn-icon ds-btn-ghost shrink-0" disabled={rideMutation !== null} onClick={closeRideDetail}><XMarkIcon className="size-4" aria-hidden="true" /></button>
                            </div>
                            <RefreshNotice refreshing={detail.isRefetching} stale={detail.isError} error={detail.error} onRetry={() => void detail.refetch()} />
                            <time className="ds-meta mt-1 block" dateTime={selectedRide.start_time}>{new Date(selectedRide.start_time).toLocaleString(language)}</time>
                            <dl className="ds-ride-history-metrics mt-2 grid grid-cols-3 gap-2 tabular-nums">
                                <div><dt className="ds-meta">{text.rideDistance}</dt><dd className="ds-body-text">{formatDistance(selectedRide.distance_meters, language)}</dd></div>
                                <div><dt className="ds-meta">{text.rideDuration}</dt><dd className="ds-body-text">{formatDuration(selectedRide.duration_seconds)}</dd></div>
                                <div><dt className="ds-meta">{text.rideAvgSpeed}</dt><dd className="ds-body-text">{formatSpeed(selectedRide.average_speed_kmh, language)}</dd></div>
                            </dl>
                            <div className="ds-ride-map">
    <Suspense fallback={<div className="h-full w-full bg-secondary" aria-hidden="true" />}>
        <LazyContentBoundary resetKey={selectedRide.id}><RideDetailMap points={selectedRide.path_data} /></LazyContentBoundary>
    </Suspense>
</div>
                            {rideMutationError && <p role="alert" className="ds-alert">{rideMutationError}</p>}
                            {renameTitle !== null ? <form className="ds-form" onSubmit={event => { event.preventDefault(); void manageSavedRide('rename'); }}>
                                <div className="ds-field">
                                    <label htmlFor="saved-ride-title" className="ds-label">{text.rideNameOptional}</label>
                                    <input id="saved-ride-title" className="ds-input" value={renameTitle} maxLength={200} autoComplete="off" disabled={rideMutation !== null} onChange={event => setRenameTitle(event.target.value)} />
                                </div>
                                <div className="ds-form-footer flex-wrap">
                                    <button type="button" className="ds-btn ds-btn-secondary" disabled={rideMutation !== null} onClick={() => setRenameTitle(null)}>{text.homeCancel}</button>
                                    <button type="submit" className="ds-btn ds-btn-primary" disabled={rideMutation !== null || !historyAuthorized || savePending.current}><CheckIcon className="size-4 shrink-0" aria-hidden="true" />{rideMutation === 'rename' ? text.rideSaving : text.rideSave}</button>
                                </div>
                            </form> : <div className="flex flex-wrap gap-2">
                                <button type="button" className="ds-btn ds-btn-secondary" disabled={rideMutation !== null || !historyAuthorized || savePending.current} onClick={() => { setRenameTitle(selectedRide.title ?? ''); setRideMutationError(''); }}>{text.rideRename}</button>
                                <button type="button" className="ds-btn ds-btn-danger" disabled={rideMutation !== null || !historyAuthorized || savePending.current} onClick={() => { setConfirmRideDelete(true); setRideMutationError(''); }}><TrashIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideDelete}</button>
                            </div>}
                            {user && <RideGpxExport key={`${selectedRide.id}:${selectedRide.title ?? ''}`} ride={selectedRide} accountId={user.id} sessionEpoch={sessionEpoch} disabled={rideMutation !== null || !historyAuthorized || confirmRideDelete} />}
                            <div className="ds-form-footer"><button type="button" onClick={closeRideDetail} disabled={rideMutation !== null} className="ds-btn ds-btn-secondary" data-autofocus><XMarkIcon className="size-4 shrink-0" aria-hidden="true" />{text.homeClose}</button></div>
                        </DialogPanel>
                    </div></div>
                </Dialog>
            )}
            
            {selectedRide && confirmRideDelete && <ConfirmationDialog open title={text.rideDeleteQuestion} message={text.rideDeleteWarning} confirmLabel={text.rideDelete} destructive confirmDisabled={rideMutation !== null} onCancel={() => { if (!rideMutationLock.current) setConfirmRideDelete(false); }} onConfirm={() => void manageSavedRide('delete')} />}
            <Dialog open={isSaveModalOpen && hasDraft} className="relative z-50" onClose={() => { if (!savePending.current) { setConfirmDiscard(false); setIsSaveModalOpen(false); } }}>
                <div aria-hidden="true" className="workspace-scrim" />
                    <div className="ds-dialog-viewport overflow-y-auto"><div className="flex min-h-full">
                        <DialogPanel className="ds-modal ds-ride-screen">
                            <div className="flex items-start justify-between gap-3">
                                <DialogTitle className="ds-h2 min-w-0 wrap-break-word">{confirmDiscard ? text.rideDiscardQuestion : text.rideReviewTitle}</DialogTitle>
                                <button type="button" aria-label={text.homeClose} className="ds-btn ds-btn-icon ds-btn-ghost shrink-0" disabled={isSaving} onClick={() => { if (!savePending.current) { setConfirmDiscard(false); setIsSaveModalOpen(false); } }}><XMarkIcon className="size-4" aria-hidden="true" /></button>
                            </div>
                            {confirmDiscard ? <div className="ds-form mt-4">
                                <p className="ds-body-text">{text.rideDiscardWarning}</p>
                                {saveError && <p role="alert" className="ds-alert">{typeof saveError === 'string' ? text[saveError] : saveError.detail}</p>}
                                <div className="flex flex-wrap justify-end gap-2">
                                    <button type="button" className="ds-btn ds-btn-secondary" autoFocus disabled={isSaving} onClick={() => { setSaveError(''); setConfirmDiscard(false); }}>{text.rideBackToReview}</button>
                                    <button type="button" className="ds-btn ds-btn-danger" disabled={isSaving} onClick={() => void discardDraft()}><TrashIcon className="size-4 shrink-0" aria-hidden="true" />{isSaving ? text.rideDiscarding : text.rideDiscard}</button>
                                </div>
                            </div> : <>
                            <dl className="ds-ride-readout mt-2 grid grid-cols-2 gap-3 tabular-nums">
                                <div><dt className="ds-meta">{text.rideDistance}</dt><dd className="ds-body-text">{formatDistance(liveDistance, language)}</dd></div>
                                <div><dt className="ds-meta">{text.rideDuration}</dt><dd className="ds-body-text">{formatDuration(liveDuration)}</dd></div>
                            </dl>
                            <div className="ds-ride-map">
    <Suspense fallback={<div className="h-full w-full bg-secondary" aria-hidden="true" />}>
        <LazyContentBoundary><RideDetailMap points={path} /></LazyContentBoundary>
    </Suspense>
</div>
                            <form onSubmit={handleSaveRide} className="ds-form ds-ride-save-form">
                                <div className="ds-field">
                                    <label htmlFor="ride-title" className="ds-label">{text.rideNameOptional}</label>
                                    <input id="ride-title" type="text" enterKeyHint="done" autoComplete="off" maxLength={200} disabled={isSaving || savePayload.current !== null} value={rideTitle} onChange={(e) => setRideTitle(e.target.value)} className="ds-input" />
                                </div>
                                {path.length >= MAX_TRACK_POINTS && <p role="status" className="text-sm text-ink-muted">{text.ridePointLimit}</p>}
                                {rejectedPoints > 0 && <p className="text-sm text-ink-muted">{text.rideGpsOutliersSkipped}</p>}
                                <p id="ride-draft-note" role={draftStorageFailed ? 'alert' : undefined} className={draftStorageFailed ? 'ds-alert' : 'text-sm text-ink-muted'}>{draftStorageFailed === 'conflict' ? text.rideDraftConflict : draftStorageFailed ? text.rideDraftStorageFailed : text.rideDraftNote}</p>
                            <div className="ds-ride-save-actions">
                                    <button type="submit" data-autofocus disabled={isSaving} className="ds-btn ds-btn-primary w-full"><CheckIcon className="size-4 shrink-0" aria-hidden="true" />{isSaving ? text.rideSaving : saveError ? text.rideRetrySave : text.rideSave}</button>
                                {saveError && <p role="alert" className="ds-alert">{typeof saveError === 'string' ? text[saveError] : saveError.detail}</p>}
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <button type="button" disabled={isSaving} onClick={() => setIsSaveModalOpen(false)} className="ds-btn ds-btn-secondary" aria-describedby="ride-draft-note">{text.rideKeepLater}</button>
                                    <button type="button" disabled={isSaving} onClick={() => { setSaveError(''); setConfirmDiscard(true); }} className="ds-btn ds-btn-ghost"><TrashIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideDiscardShort}</button>
                                </div>
                            </div>
                            </form>
                            </>}
                        </DialogPanel>
                    </div></div>
            </Dialog>
        </section>
    );
}