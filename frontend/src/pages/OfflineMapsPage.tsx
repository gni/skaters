import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog as Dialog } from '@/shared/ui/PlatformDialog';
import { LazyContentBoundary } from '@/shared/ui/LazyContentBoundary';
import { useLocale } from '@/shared/i18n/locale';
import { getNativeOfflineMaps, getPlatformCapabilities, platformLifecycle, useConnectivityHint } from '@/shared/platform';
import type { OfflineMapBridge, OfflineMapProgress } from '@/shared/platform/native/offlineMapBridge';
import { MAX_OFFLINE_STORAGE_BYTES, type OfflineMapPackage } from '@/shared/platform/native/offlineMaps';

const OfflineRegionMap = lazy(() => import('@/shared/map/OfflineRegionMap'));
type Operation = 'catalog' | 'install' | 'remove';
type Confirmation = { operation: 'install' | 'remove'; entry: OfflineMapPackage };

function pollWhileVisible(read: (isCurrent: () => boolean) => Promise<void>, delay: number): () => void {
  let alive = true;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isCurrent = () => alive;

  function clearTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  async function poll() {
    clearTimer();
    if (!alive || running || platformLifecycle.isHidden()) return;
    running = true;
    try {
      await read(isCurrent);
    } finally {
      running = false;
      if (alive && !platformLifecycle.isHidden()) {
        timer = setTimeout(() => { void poll(); }, delay);
      }
    }
  }

  const unsubscribe = platformLifecycle.onVisibilityChange(() => {
    if (platformLifecycle.isHidden()) clearTimer();
    else void poll();
  });
  void poll();
  return () => {
    alive = false;
    clearTimer();
    unsubscribe();
  };
}

function packageKey(entry: OfflineMapPackage): string {
  return `${entry.id}:${entry.version}:${entry.sha256}`;
}

export default function OfflineMapsPage() {
  const bridge = getNativeOfflineMaps();
  return bridge ? <OfflineMapWorkspace bridge={bridge} /> : null;
}

function OfflineMapWorkspace({ bridge }: { bridge: OfflineMapBridge }) {
  const { language, text } = useLocale();
  const [installed, setInstalled] = useState<readonly OfflineMapPackage[] | undefined>();
  const [catalog, setCatalog] = useState<readonly OfflineMapPackage[] | undefined>();
  const [progress, setProgress] = useState<OfflineMapProgress | null | undefined>();
  const [storageFailed, setStorageFailed] = useState(false);
  const [statusFailed, setStatusFailed] = useState(false);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [operationFailed, setOperationFailed] = useState(false);
  const [pending, setPending] = useState<Operation | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [allowMetered, setAllowMetered] = useState(false);
  const connectivity = useConnectivityHint();
  const platform = getPlatformCapabilities().platform;
  const requiresNetworkConsent = platform === 'windows' || platform === 'macos' || platform === 'linux';
  const [selected, setSelected] = useState<string | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelRequested, setCancelRequested] = useState<string | null>(null);
  const [cancelFailed, setCancelFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const mounted = useRef(false);
  const pendingRef = useRef<Operation | null>(null);
  const cancelling = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Foreground-only local progress reads; never fetch the remote catalog automatically.
  useEffect(() => pollWhileVisible(async isCurrent => {
    try {
      const result = await bridge.progress();
      if (!isCurrent()) return;
      setProgress(result);
      setStatusFailed(false);
      setCancelRequested(current => current === result?.transferId ? current : null);
    } catch {
      if (!isCurrent()) return;
      setProgress(undefined);
      setStatusFailed(true);
    }
  }, 1500), [bridge, revision]);

  useEffect(() => pollWhileVisible(async isCurrent => {
    try {
      if (pendingRef.current === 'install' || pendingRef.current === 'remove') return;
      const result = await bridge.installed();
      if (!isCurrent()) return;
      if (pendingRef.current === null || pendingRef.current === 'catalog') {
        setInstalled(current => {
          if (current && JSON.stringify(current) === JSON.stringify(result.packages)) return current;
          return result.packages;
        });
        setStorageFailed(false);
        setSelected(current => result.packages.some(entry => packageKey(entry) === current) ? current : null);
      }
    } catch {
      if (!isCurrent()) return;
      // Retain the last verified inventory for the viewer. Mutations remain disabled.
      setStorageFailed(true);
    }
  }, 4000), [bridge, revision]);

  function refreshLocal() {
    setStorageFailed(true);
    setProgress(undefined);
    setRevision(value => value + 1);
  }

  const canMutate = installed !== undefined && !storageFailed && !statusFailed && progress === null && pending === null && !cancelPending;
  const regions = installed ?? [];
  const installedById = new Map(regions.map(entry => [entry.id, entry]));
  const viewer = regions.find(entry => packageKey(entry) === selected);
  const totalBytes = regions.reduce((total, entry) => total + entry.sizeBytes, 0);
  const numbers = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const bytes = (size: number) => `${numbers.format(size / (1024 * 1024))} ${text.offlineSizeUnit}`;

  async function loadCatalog() {
    if (pendingRef.current !== null || connectivity === 'offline') return;
    pendingRef.current = 'catalog';
    setPending('catalog');
    setCatalogFailed(false);
    try {
      const result = await bridge.catalog();
      if (mounted.current) setCatalog(result.packages);
    } catch {
      if (mounted.current) setCatalogFailed(true);
    } finally {
      pendingRef.current = null;
      if (mounted.current) setPending(null);
    }
  }

  async function confirmOperation() {
    if (!confirmation || !canMutate || pendingRef.current !== null || cancelling.current) return;
    const { entry, operation } = confirmation;
    if (operation === 'install' && (connectivity === 'offline' || (requiresNetworkConsent && !allowMetered))) return;
    pendingRef.current = operation;
    setPending(operation);
    setConfirmation(null);
    setSelected(null);
    setOperationFailed(false);
    setCancelFailed(false);
    try {
      if (operation === 'install') await bridge.install(entry, allowMetered);
      else await bridge.remove(entry.id, entry.version, true);
    } catch {
      if (mounted.current) {
        setOperationFailed(true);
        if (operation === 'install') {
          setCatalog(undefined);
          setCatalogFailed(true);
        }
      }
    } finally {
      pendingRef.current = null;
      if (mounted.current) {
        refreshLocal();
        setPending(null);
      }
    }
  }

  async function cancelDownload() {
    if (!progress || progress.publishing || cancelling.current || cancelRequested === progress.transferId) return;
    const id = progress.transferId;
    cancelling.current = true;
    setCancelPending(true);
    setCancelFailed(false);
    try {
      const accepted = await bridge.cancel(id);
      if (mounted.current) {
        if (accepted) setCancelRequested(id);
        else setCancelFailed(true);
      }
    } catch {
      if (mounted.current) setCancelFailed(true);
    } finally {
      cancelling.current = false;
      if (mounted.current) setCancelPending(false);
    }
  }

  function details(entry: OfflineMapPackage) {
    return <p className="mt-1 break-words text-sm text-ink-muted">{bytes(entry.sizeBytes)} · {text.offlineMapsVersion} {entry.version} · {text.offlineMapsZoom} {entry.minZoom}-{entry.maxZoom}</p>;
  }

  return <section className="ds-container ds-offline-layout space-y-5">
    <header className="space-y-2">
      <Link to="/" className="ds-btn ds-btn-secondary">{text.offlineMapsBack}</Link>
      <h1 className="ds-page-title mt-3">{text.offlineMaps}</h1>
      <p className="text-sm text-ink-muted">{text.offlineMapsDescription}</p>
      <p className="text-sm text-ink-muted">{text.offlineMapsCoverageNote}</p>
    </header>

    {(installed === undefined || progress === undefined || storageFailed || statusFailed) && <div className="space-y-2">
      {storageFailed && <p role="alert" className="text-sm text-danger">{text.offlineMapsStorageFailed}</p>}
      {statusFailed && <p role="alert" className="text-sm text-danger">{text.offlineMapsStatusFailed}</p>}
      {!storageFailed && !statusFailed && <p role="status" className="text-sm text-ink-muted">{text.offlineMapsChecking}</p>}
      <button type="button" className="ds-btn ds-btn-secondary" disabled={pending === 'install' || pending === 'remove'} onClick={refreshLocal}>{text.retry}</button>
    </div>}
    {operationFailed && <p role="alert" className="text-sm text-danger">{text.offlineMapsOperationFailed}</p>}
    {cancelFailed && <p role="alert" className="text-sm text-danger">{text.offlineMapsCancelFailed}</p>}

    {(progress || pending === 'install' || pending === 'remove') && <section aria-labelledby="offline-transfer" className="ds-offline-transfer min-w-0 space-y-4 border-t border-border pt-6">
      <h2 id="offline-transfer" className="ds-h2">{text.offlineMapsTransfer}</h2>
      {progress ? <>
        <p className="break-words font-medium">{catalog?.find(entry => entry.id === progress.regionId)?.name ?? installedById.get(progress.regionId)?.name ?? progress.regionId}</p>
        <progress className="ds-download-progress w-full" aria-label={text.offlineMapsTransfer} max={progress.totalBytes} value={progress.receivedBytes} />
        <p className="text-sm font-medium tabular-nums text-ink-muted">{bytes(progress.receivedBytes)} / {bytes(progress.totalBytes)}</p>
        {progress.publishing && <p role="status" className="text-sm">{text.offlineMapsInstalling}</p>}
        {cancelRequested === progress.transferId && <p role="status" className="text-sm">{text.offlineMapsCancelRequested}</p>}
        {!progress.publishing && <button type="button" className="ds-btn ds-btn-secondary" disabled={cancelPending || cancelRequested === progress.transferId} onClick={() => void cancelDownload()}>{cancelPending ? text.offlineMapsCancelling : text.offlineMapsCancel}</button>}
      </> : <p role="status" className="text-sm">{text.offlineMapsPreparing}</p>}
    </section>}

    {viewer && <section className="ds-offline-viewer min-w-0 space-y-4 border-t border-border pt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="ds-h2 break-words">{viewer.name}</h2><p className="text-sm text-ink-muted">{text.offlineMapsLocalOnly}</p></div>
        <button type="button" className="ds-btn ds-btn-secondary" onClick={() => setSelected(null)}>{text.offlineMapsCloseViewer}</button>
      </div>
      <Suspense fallback={<div role="status" className="ds-loading-state">{text.loadingPage}</div>}>
        <LazyContentBoundary>
          <OfflineRegionMap bridge={bridge} entry={viewer} unavailableLabel={text.offlineMapsTileUnavailable} />
        </LazyContentBoundary>
      </Suspense>
    </section>}

    <section aria-labelledby="offline-installed" className="min-w-0 space-y-4 border-t border-border pt-6">
      <h2 id="offline-installed" className="ds-h2">{text.offlineMapsInstalled}</h2>
      {installed !== undefined && !storageFailed && <>
        <p className="text-sm tabular-nums text-ink-muted">{text.offlineMapsStorageUsed}: {bytes(totalBytes)} / {bytes(MAX_OFFLINE_STORAGE_BYTES)}</p>
        <div className="ds-storage-meter" role="meter" aria-label={text.offlineMapsStorageUsed} aria-valuemin={0} aria-valuemax={MAX_OFFLINE_STORAGE_BYTES} aria-valuenow={Math.max(0, Math.min(totalBytes, MAX_OFFLINE_STORAGE_BYTES))} aria-valuetext={`${bytes(totalBytes)} / ${bytes(MAX_OFFLINE_STORAGE_BYTES)}`}>
          <span aria-hidden="true" style={{ inlineSize: `${Math.max(0, Math.min(100, totalBytes / MAX_OFFLINE_STORAGE_BYTES * 100))}%` }} />
        </div>
        {regions.length === 0 && <div className="ds-empty-state"><p>{text.offlineMapsEmpty}</p><button type="button" className="ds-btn ds-btn-secondary" onClick={() => document.getElementById('offline-available')?.focus()}>{text.offlineMapsAvailable}</button></div>}
      </>}
      <ul className={regions.length > 0 ? 'ds-settings-group' : undefined}>
        {regions.map(entry => <li key={entry.id} className="ds-offline-region flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0 flex-1"><h3 className="break-words font-medium">{entry.name}</h3>{details(entry)}</div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ds-btn ds-btn-secondary" disabled={pending === 'install' || pending === 'remove'} aria-pressed={selected === packageKey(entry)} onClick={() => setSelected(packageKey(entry))}>{text.offlineMapsView}</button>
            <button type="button" className="ds-btn ds-btn-secondary" disabled={!canMutate} onClick={() => setConfirmation({ operation: 'remove', entry })}>{text.offlineMapsRemove}</button>
          </div>
        </li>)}
      </ul>
    </section>

    <section aria-labelledby="offline-available" className="min-w-0 space-y-4 border-t border-border pt-6">
      <h2 id="offline-available" tabIndex={-1} className="ds-h2">{text.offlineMapsAvailable}</h2>
      <button type="button" className="ds-btn ds-btn-primary" disabled={pending !== null || connectivity === 'offline'} onClick={() => void loadCatalog()}>{pending === 'catalog' ? text.offlineMapsChecking : catalog === undefined ? text.offlineMapsFind : text.offlineMapsRefresh}</button>
      {connectivity === 'offline' && <p role="status" className="text-sm text-ink-muted">{text.connectivityOffline}</p>}
      {catalogFailed && <p role="alert" className="text-sm text-danger">{text.offlineMapsCatalogFailed}</p>}
      {pending === 'catalog' && <p role="status" className="ds-meta">{catalog === undefined ? text.offlineMapsChecking : text.refreshingContent}</p>}
      {catalogFailed && catalog !== undefined && catalog.length > 0 && <p role="status" className="ds-meta">{text.refreshShowingPrevious}</p>}
      {!catalogFailed && pending !== 'catalog' && catalog?.length === 0 && <p className="ds-empty-state">{text.offlineMapsCatalogEmpty}</p>}
      <ul className="grid gap-3 md:grid-cols-2">
        {catalog?.map(entry => {
          const local = installedById.get(entry.id);
          return <li key={entry.id} className="ds-offline-region flex flex-col items-start gap-4 p-4">
            <div className="min-w-0"><h3 className="break-words font-medium">{entry.name}</h3>{details(entry)}</div>
            {local && local.version >= entry.version ? <span className="text-xs font-medium text-success">{text.offlineMapsInstalledLabel}</span> : <button type="button" className="ds-btn ds-btn-secondary" disabled={!canMutate || catalogFailed || connectivity === 'offline'} onClick={() => { setAllowMetered(false); setConfirmation({ operation: 'install', entry }); }}>{local ? text.offlineMapsUpdate : text.offlineMapsDownload}</button>}
          </li>;
        })}
      </ul>
    </section>

    {confirmation && <Dialog open onClose={() => setConfirmation(null)} className="relative z-50">
      <div className="workspace-scrim" aria-hidden="true" />
      <div className="ds-dialog-viewport overflow-y-auto md:p-4">
        <div className="flex min-h-full items-end justify-center md:items-center">
          <DialogPanel className="ds-modal w-full max-w-md space-y-5 rounded-t-xl rounded-b-none md:rounded-xl">
            <DialogTitle className="ds-h2 break-words">{confirmation.entry.name}</DialogTitle>
            {details(confirmation.entry)}
            <p className="text-sm">{confirmation.operation === 'install' ? text.offlineMapsDownloadConfirm : text.offlineMapsRemoveConfirm}</p>
            {confirmation.operation === 'install' && <div className="space-y-3">
              <p className="text-sm text-ink-muted">{requiresNetworkConsent ? text.offlineMapsDesktopNetworkCost : text.offlineMapsUnmeteredOnly}</p>
              {connectivity === 'offline' && <p role="status" className="text-sm text-ink-muted">{text.connectivityOffline}</p>}
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-sm">
                <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-primary" checked={allowMetered} onChange={event => setAllowMetered(event.target.checked)} />
                <span>{text.offlineMapsAllowMetered}</span>
              </label>
            </div>}
            <div className="flex flex-wrap gap-2">
              <button type="button" data-autofocus className="ds-btn ds-btn-secondary" onClick={() => setConfirmation(null)}>{text.homeClose}</button>
              <button type="button" className="ds-btn ds-btn-primary" disabled={!canMutate || (confirmation.operation === 'install' && (connectivity === 'offline' || (requiresNetworkConsent && !allowMetered)))} onClick={() => void confirmOperation()}>{confirmation.operation === 'install' ? text.offlineMapsConfirmDownload : text.offlineMapsConfirmRemove}</button>
            </div>
          </DialogPanel>
        </div>
      </div>
    </Dialog>}
  </section>;
}
