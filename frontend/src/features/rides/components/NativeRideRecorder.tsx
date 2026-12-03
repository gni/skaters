import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { getNativeRecordingCapability, useConnectivityHint } from '@/shared/platform';
import { useLocale } from '@/shared/i18n/locale';
import { useClientUpgradeStatus } from '@/shared/api/useClientUpgradeStatus';
import { LazyContentBoundary } from '@/shared/ui/LazyContentBoundary';
import { haversineDistancePoints } from '@/shared/utils/distance';
import { GPS_SAMPLE_MAX_AGE_MS } from '@/shared/utils/rideLimits';
import { useNativeRideRecorder } from '../useNativeRideRecorder';
import type { NativeRideClient } from '../nativeRecording';

const LiveTrackingMap = lazy(() => import('./RideMaps').then(module => ({ default: module.LiveTrackingMap })));
const RideDetailMap = lazy(() => import('./RideMaps').then(module => ({ default: module.RideDetailMap })));

interface Props {
    client: NativeRideClient;
    requestPermissions(): Promise<void>;
    allowStart: boolean;
    onSaved(rideId: number): void;
}

function formatDuration(milliseconds: number): string {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds % 3600 / 60).toString().padStart(2, '0');
    const remainder = (seconds % 60).toString().padStart(2, '0');
    return hours ? `${hours}:${minutes}:${remainder}` : `${minutes}:${remainder}`;
}

export function NativeRideRecorder({ client, requestPermissions, allowStart, onSaved }: Props) {
    const { language, text } = useLocale();
    const connectivity = useConnectivityHint();
    const upgradeRequired = useClientUpgradeStatus() === 'required';
    const state = useNativeRideRecorder(client);
    const { draft, inventory, ready, reading, statusFailed, operation, operationFailed } = state;
    const [editedTitles, setEditedTitles] = useState<Readonly<Record<string, string>>>({});
    const [confirmDiscard, setConfirmDiscard] = useState<{ rideId: string; revision: number } | null>(null);
    const [permissionCheckFailed, setPermissionCheckFailed] = useState(false);
    const [localStartAttempt, setLocalStartAttempt] = useState(false);
    const [batterySettingsFailed, setBatterySettingsFailed] = useState(false);
    const [openingBatterySettings, setOpeningBatterySettings] = useState(false);
    const openBatterySettings = getNativeRecordingCapability()?.openBatterySettings;
    const busy = operation !== null;
    const canMutate = ready && inventory !== null && !statusFailed && !busy;
    const recording = draft?.isRecording === true;
    const canStart = !upgradeRequired && allowStart && canMutate && inventory?.canStart === true && !recording;
    const canStartLocal = canStart && inventory?.canStartLocal === true;
    const preferLocalStart = connectivity === 'offline' && canStartLocal;
    const rideTitle = draft ? (draft.uploadFrozen ? draft.title : editedTitles[draft.clientRideId] ?? draft.title) : '';
    const discardConfirmed = draft !== null && confirmDiscard?.rideId === draft.clientRideId && confirmDiscard.revision === draft.revision;

    useEffect(() => {
        if (!ready || statusFailed || !inventory) return;
        const editableIds = new Set(inventory.drafts.filter(item => !item.uploadFrozen).map(item => item.clientRideId));
        setEditedTitles(current => {
            const entries = Object.entries(current);
            const retained = entries.filter(([id]) => editableIds.has(id));
            return retained.length === entries.length ? current : Object.fromEntries(retained);
        });
    }, [inventory, ready, statusFailed]);

    useEffect(() => {
        if (statusFailed || !ready || !discardConfirmed) setConfirmDiscard(null);
    }, [statusFailed, ready, discardConfirmed]);

    function clearEditedTitle(rideId: string) {
        setEditedTitles(current => {
            const next = { ...current };
            delete next[rideId];
            return next;
        });
    }
    const path = draft?.path;
    const distance = useMemo(() => path?.reduce((total, point, index, points) => {
        const previous = points[index - 1];
        return previous ? total + haversineDistancePoints(previous[0], previous[1], point[0], point[1]) : total;
    }, 0) ?? 0, [path]);
    const duration = draft ? (draft.stoppedAt ?? (statusFailed ? draft.updatedAt : Date.now())) - draft.startedAt : 0;
    const lastFix = draft?.path.at(-1)?.[2];
    const now = Date.now();
    const gpsRecent = lastFix !== undefined && now >= lastFix && now - lastFix < GPS_SAMPLE_MAX_AGE_MS;
    const error = operationFailed && {
        start: permissionCheckFailed ? text.rideNativePermissionCheckFailed : localStartAttempt ? text.rideNativeLocalStartFailed : text.rideNativeStartFailed,
        stop: text.rideNativeStopFailed,
        upload: text.rideNativeUploadFailed,
        discard: text.rideDiscardFailed,
    }[operationFailed];
    const stopMessage = draft?.stopReason && {
        user: '',
        point_limit: text.ridePointLimit,
        duration_limit: text.rideNativeInterrupted,
        permission_lost: text.rideNativePermissionLost,
        location_unavailable: text.rideNativeInterrupted,
        storage_failure: text.rideNativeStorageFailed,
        process_interrupted: text.rideNativeInterrupted,
        session_changed: text.rideNativeInterrupted,
        clock_changed: text.rideNativeClockChanged,
    }[draft.stopReason];

    async function start(localOnly: boolean) {
        if (!canStart || (localOnly && !canStartLocal)) return;
        setConfirmDiscard(null);
        await state.run('start', async assertCurrent => {
            setLocalStartAttempt(localOnly);
            setPermissionCheckFailed(false);
            try {
                await requestPermissions();
            } catch (error) {
                assertCurrent();
                setPermissionCheckFailed(true);
                throw error;
            }
            assertCurrent();
            const started = await client.start(localOnly);
            assertCurrent();
            state.rememberStarted(started);
            return started;
        });
    }

    async function stop() {
        if (busy || (!draft?.isRecording && !statusFailed)) return;
        const rideId = !statusFailed && draft?.isRecording ? draft.clientRideId : undefined;
        await state.run('stop', () => rideId ? client.stop(rideId) : client.stopActive());
    }

    async function upload() {
        if (!draft?.canUpload || !canMutate) return;
        const title = draft.uploadFrozen ? draft.title : rideTitle.trim() ||
            text.rideDefaultName.replace('{date}', () => new Date(draft.startedAt).toLocaleString(language));
        const result = await state.run('upload', async () => {
            const response = await client.upload(draft.clientRideId, draft.revision, title);
            if (response.status !== 201 || response.savedRideId === null) throw new Error('Ride upload unconfirmed');
            return response.savedRideId;
        });
        if (result.ok) {
            clearEditedTitle(draft.clientRideId);
            onSaved(result.value);
        }
    }

    async function discard() {
        if (!draft || recording || !canMutate || !discardConfirmed) return;
        const result = await state.run('discard', () => client.discard(draft.clientRideId, draft.revision));
        if (result.ok) {
            clearEditedTitle(draft.clientRideId);
            setConfirmDiscard(null);
        }
    }

    return (
        <section aria-labelledby="native-ride-recorder-title" className={`ds-ride-recorder space-y-4 ${recording ? 'ds-ride-recorder--active' : draft ? 'ds-ride-recorder--draft' : 'ds-ride-recorder--idle'}`} aria-busy={busy || (!ready && reading)}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                    <h2 id="native-ride-recorder-title" className="ds-ride-heading">{recording ? text.rideRecording : draft ? text.rideUnsaved : text.rideRecord}</h2>
                    <p className="ds-body-text mt-1 text-ink-muted">{recording ? text.rideNativeRecordingHelp : draft ? text.rideNativeQueueNote : text.rideNativeRecordHelp}</p>
                </div>
                {recording ? (
                    <button type="button" className="ds-btn ds-btn-danger ds-ride-action w-full shrink-0 sm:w-auto" disabled={busy} onClick={() => void stop()}>{operation === 'stop' ? text.rideNativeStopping : text.rideStopRecording}</button>
                ) : (
                    <div className="flex shrink-0 flex-col gap-2">
                        <button type="button" className="ds-btn ds-btn-primary ds-ride-action w-full sm:w-auto" disabled={!canStart} onClick={() => void start(preferLocalStart)}>{operation === 'start' ? text.rideNativeStarting : preferLocalStart ? text.rideNativeStartLocal : text.rideStartRecording}</button>
                        {canStartLocal && !preferLocalStart && operationFailed === 'start' && !permissionCheckFailed && !localStartAttempt && <button type="button" className="ds-btn ds-btn-secondary" onClick={() => void start(true)}>{text.rideNativeStartLocal}</button>}
                    </div>
                )}
            </div>
            {!allowStart && !recording && !upgradeRequired && <p role="status" className="text-sm text-ink-muted">{text.rideNativeLegacyPending}</p>}
            {!upgradeRequired && allowStart && ready && !statusFailed && !recording && inventory && !inventory.canStart && <p role="status" className="text-sm text-ink-muted">{text.rideNativeQueueCapacity}</p>}
            {!recording && inventory && inventory.drafts.length > 0 && <section aria-label={text.rideNativeQueueTitle} className="space-y-2">
                <h3 className="ds-h3">{text.rideNativeQueueTitle} ({inventory.drafts.length})</h3>
                <ul className="max-h-64 overflow-auto overscroll-contain rounded-lg border border-border">
                    {inventory.drafts.map(item => {
                        const date = new Date(item.startedAt);
                        const label = item.title || text.rideDefaultName.replace('{date}', () => date.toLocaleString(language));
                        return <li key={item.clientRideId} className="border-b border-border last:border-b-0">
                            <button type="button" aria-pressed={draft?.clientRideId === item.clientRideId}
                                disabled={!canMutate || reading || inventory.drafts.some(candidate => candidate.stoppedAt === null)}
                                className="flex min-h-[var(--ds-button-size)] w-full flex-col items-start gap-1 px-4 py-2 text-start pointer-fine:hover:bg-secondary active:bg-secondary aria-pressed:bg-accent-subtle aria-pressed:text-accent-text disabled:opacity-70"
                                onClick={() => {
                                    setConfirmDiscard(null);
                                    void state.selectDraft(item.clientRideId);
                                }}>
                                <span className="w-full break-words font-medium">{label}</span>
                                <time className="text-xs text-ink-muted" dateTime={date.toISOString()}>{date.toLocaleString(language)}</time>
                                {item.uploadFrozen && <span className="text-xs text-ink-muted">{text.rideNativeQueueFrozen}</span>}
                            </button>
                        </li>;
                    })}
                </ul>
            </section>}
            {!ready && !statusFailed && <p role="status" className="text-sm text-ink-muted">{text.rideNativeChecking}</p>}
            {connectivity === 'offline' && ready && !statusFailed && <p role="status" className="ds-alert">
                {recording ? text.rideNativeOfflineRecording : draft ? text.rideNativeOfflineDraft : upgradeRequired ? text.clientUpgradeRequiredNotice : inventory?.canStartLocal ? text.rideNativeOfflineStart : text.rideNativeOfflineUnavailable}
                {!recording && draft && inventory?.canStart && allowStart && <span className="mt-1 block">{inventory.canStartLocal ? text.rideNativeOfflineStart : text.rideNativeOfflineUnavailable}</span>}
            </p>}
            {statusFailed && (
                <div className="ds-alert space-y-2">
                    <p role="alert">{text.rideNativeStatusUnknown}</p>
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className="ds-btn ds-btn-secondary" disabled={busy || reading} onClick={() => void state.retryStatus()}>{text.rideNativeRetryStatus}</button>
                        {!recording && <button type="button" className="ds-btn ds-btn-danger" disabled={busy} onClick={() => void stop()}>{operation === 'stop' ? text.rideNativeStopping : text.rideNativeStopActive}</button>}
                    </div>
                </div>
            )}
            {error && <p role="alert" className="ds-alert">{error}</p>}
            {stopMessage && !recording && <p role="status" className="ds-alert">{stopMessage}</p>}
            {!recording && !statusFailed && draft?.stopReason === 'process_interrupted' && openBatterySettings && <section className="ds-alert space-y-2">
                <p className="text-sm">{text.rideAndroidInterruptionHelp}</p>
                <button type="button" className="ds-btn ds-btn-secondary" disabled={busy || openingBatterySettings} onClick={async () => {
                    if (openingBatterySettings) return;
                    setOpeningBatterySettings(true);
                    setBatterySettingsFailed(false);
                    try { setBatterySettingsFailed(!(await openBatterySettings())); }
                    catch { setBatterySettingsFailed(true); }
                    finally { setOpeningBatterySettings(false); }
                }}>{text.rideAndroidOpenBatterySettings}</button>
                {batterySettingsFailed && <p role="status" className="text-sm">{text.rideAndroidBatterySettingsUnavailable}</p>}
            </section>}
            {recording && <p role="status" className="ds-ride-status text-sm text-ink-muted">{statusFailed ? text.rideNativeStatusUnknown : gpsRecent ? text.rideGpsAcquired : draft.path.length ? text.rideGpsInterrupted : text.rideGpsWaiting}</p>}
            {draft && (
                <>
                    <dl className="ds-ride-readout grid grid-cols-2 gap-3 tabular-nums">
                        <div className="min-w-0 p-3 sm:p-4"><dt className="text-sm text-ink-muted">{text.rideDistance}</dt><dd className="mt-2 tabular-nums">{new Intl.NumberFormat(language, { style: 'unit', unit: 'kilometer', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(distance / 1000)}</dd></div>
                        <div className="min-w-0 p-3 sm:p-4"><dt className="text-sm text-ink-muted">{text.rideDuration}</dt><dd className="mt-2 tabular-nums">{formatDuration(duration)}</dd></div>
                    </dl>
                    {(recording || draft.path.length >= 2) && (
                        <div className="ds-ride-map">
                            <Suspense fallback={<div className="h-full w-full" aria-hidden="true" />}>
                                <LazyContentBoundary key={draft.clientRideId}>{recording ? <LiveTrackingMap path={draft.path} /> : <RideDetailMap points={draft.path} />}</LazyContentBoundary>
                            </Suspense>
                        </div>
                    )}
                    {!recording && (
                        discardConfirmed ? (
                            <div className="space-y-3">
                                <p role="alert">{draft.uploadFrozen ? text.rideNativeDiscardFrozen : text.rideNativeDiscardConfirm}</p>
                                <div className="flex flex-wrap gap-2">
                                    <button type="button" className="ds-btn ds-btn-secondary" disabled={busy} onClick={() => setConfirmDiscard(null)}>{text.rideBackToReview}</button>
                                    <button type="button" className="ds-btn ds-btn-danger" disabled={!canMutate} onClick={() => void discard()}>{operation === 'discard' ? text.rideDiscarding : text.rideDiscard}</button>
                                </div>
                            </div>
                        ) : (
                            <form className="ds-form" onSubmit={event => { event.preventDefault(); void upload(); }}>
                                {draft.canUpload ? (
                                    <div className="ds-field">
                                        <label htmlFor="native-ride-title" className="ds-label">{text.rideNameOptional}</label>
                                        <input id="native-ride-title" className="ds-input" enterKeyHint="done" autoComplete="off" value={rideTitle} maxLength={200} disabled={!canMutate || draft.uploadFrozen} onChange={event => setEditedTitles(current => ({ ...current, [draft.clientRideId]: event.target.value }))} />
                                        {draft.uploadFrozen && <p className="text-sm text-ink-muted">{text.rideNativeFrozenTitle}</p>}
                                    </div>
                                ) : <p className="text-sm text-ink-muted">{text.rideNativeIncomplete}</p>}
                                <div className="flex flex-wrap gap-2">
                                    {draft.canUpload && <button type="submit" className="ds-btn ds-btn-primary" disabled={!canMutate}>{operation === 'upload' ? text.rideSaving : draft.uploadFrozen ? text.rideRetrySave : text.rideSave}</button>}
                                    <button type="button" className="ds-btn ds-btn-ghost" disabled={!canMutate} onClick={() => setConfirmDiscard({ rideId: draft.clientRideId, revision: draft.revision })}>{text.rideDiscardShort}</button>
                                </div>
                            </form>
                        )
                    )}
                </>
            )}
        </section>
    );
}
