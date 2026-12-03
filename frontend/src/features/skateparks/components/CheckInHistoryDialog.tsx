import { useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useAuth } from '@/features/auth';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import type { Skatepark } from '@/shared/api/contracts';
import { useLocale } from '@/shared/i18n/locale';
import { useChunkReloadBlocker } from '@/shared/platform/chunkRecovery';
import { ConfirmationDialog } from '@/shared/ui/ConfirmationDialog';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { getCheckInHistory, removeCheckIn, type OwnedCheckIn } from '../api';
import { refreshCheckInQueries } from '../checkInQueries';
import { formatParkName } from '../formatParkName';

export function CheckInHistoryDialog({ park, accountId, onClose }: { park: Skatepark; accountId: number; onClose: () => void }) {
    const { language, text } = useLocale();
    const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed, refreshUser } = useAuth();
    const authorized = user?.id === accountId && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
    const queryClient = useQueryClient();
    const queryKey = accountQueryKey(accountId, 'skateparks', 'checkins', park.id);
    const pending = useRef(false);
    const heading = useRef<HTMLHeadingElement>(null);
    const [target, setTarget] = useState<OwnedCheckIn | null>(null);
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
    useChunkReloadBlocker(true);
    const history = useInfiniteQuery({
        queryKey,
        queryFn: ({ pageParam, signal }) => getCheckInHistory(park.id, pageParam, signal),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: page => page.nextBefore ?? undefined,
        enabled: authorized,
        retry: false,
        networkMode: 'always',
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
    });
    const data = readableQueryData(history.data, history.error, authorized);
    const visits = [...new Map((data?.pages.flatMap(page => page.items) ?? []).map(visit => [visit.stable_id, visit])).values()];
    const formatter = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });

    function closeHistory() {
        if (!pending.current) onClose();
    }

    async function confirmRemoval() {
        if (!authorized || sessionEpoch !== getSessionGeneration() || !target || pending.current || !visits.some(visit => visit.stable_id === target.stable_id)) return;
        const identity = target.stable_id;
        const checkSession = captureSessionGeneration();
        pending.current = true;
        setBusy(true);
        setFeedback(null);
        try {
            checkSession();
            await removeCheckIn(identity);
            checkSession();
            await queryClient.cancelQueries({ queryKey, exact: true });
            checkSession();
            queryClient.setQueryData<InfiniteData<Awaited<ReturnType<typeof getCheckInHistory>>, string | undefined>>(queryKey, previous => previous ? {
                ...previous,
                pages: previous.pages.map(page => ({ ...page, items: page.items.filter(visit => visit.stable_id !== identity) })),
            } : previous);
            setTarget(null);
            setFeedback({ error: false, message: text.checkInRemoved });
            // Refresh failure does not turn a confirmed deletion into a failed one.
            await refreshCheckInQueries(queryClient, accountId, checkSession, refreshUser).catch(() => undefined);
        } catch (error) {
            try {
                checkSession();
                setFeedback({ error: true, message: rateLimitedErrorMessage(error, text.checkInRemovalFailed) });
                setTarget(null);
                // A transport failure can mean that the deletion committed but
                // its response was lost. Reconcile all affected account data.
                await refreshCheckInQueries(queryClient, accountId, checkSession, refreshUser).catch(() => undefined);
            } catch { /* Do not update another account's state. */ }
        } finally {
            pending.current = false;
            setBusy(false);
            heading.current?.focus();
        }
    }

    return <>
        <PlatformDialog open onClose={closeHistory} className="relative z-50">
            <div className="workspace-scrim" aria-hidden="true" />
            <div className="ds-dialog-viewport overflow-y-auto md:p-4">
                <div className="flex min-h-full items-end justify-center md:items-center">
                    <DialogPanel className="ds-modal w-full max-w-md space-y-4 rounded-t-xl rounded-b-none md:rounded-xl">
                        <header className="flex items-start justify-between gap-3">
                            <div className="min-w-0"><DialogTitle ref={heading} tabIndex={-1} className="ds-h2">{text.checkInManageVisits}</DialogTitle><p className="ds-meta wrap-break-word">{formatParkName(park.name)}</p></div>
                            <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" disabled={busy} aria-label={text.homeClose} onClick={closeHistory}><XMarkIcon className="size-4" aria-hidden="true" /></button>
                        </header>
                        {!authorized && <p role="status" className="ds-meta">{text.refreshSessionRequired}</p>}
                        {authorized && history.isPending && <p role="status" className="ds-meta">{text.logLoading}</p>}
                        {authorized && <RefreshNotice refreshing={data !== undefined && history.isRefetching} stale={data !== undefined && history.isError} error={history.error} onRetry={() => void history.refetch()} />}
                        {authorized && history.isError && !data && <div className="ds-alert space-y-2"><p role="alert">{rateLimitedErrorMessage(history.error, text.logLoadFailed)}</p><button type="button" className="ds-btn ds-btn-secondary" disabled={history.isFetching || busy} onClick={() => void history.refetch()}>{text.retry}</button></div>}
                        {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'ds-alert' : 'ds-meta'}>{feedback.message}</p>}
                        {authorized && data && <>
                            {visits.length === 0 && !history.hasNextPage && <p className="ds-meta">{text.checkInNoVisits}</p>}
                            <ul className="divide-y divide-border">
                                {visits.map(visit => <li key={visit.stable_id} className="flex items-center justify-between gap-3 py-2">
                                    <time className="text-sm" dateTime={visit.timestamp}>{formatter.format(new Date(visit.timestamp))}</time>
                                    <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost shrink-0 text-danger" disabled={busy || history.isFetching} aria-label={`${text.checkInRemoveVisit}: ${formatter.format(new Date(visit.timestamp))}`} onClick={() => setTarget(visit)}><TrashIcon className="size-4" aria-hidden="true" /></button>
                                </li>)}
                            </ul>
                            {history.hasNextPage && <button type="button" className="ds-btn ds-btn-secondary" disabled={busy || history.isFetching} onClick={() => void history.fetchNextPage({ cancelRefetch: false })}>{history.isFetchingNextPage ? text.logLoading : text.rideLoadMore}</button>}
                        </>}
                        <div className="ds-form-footer"><button type="button" data-autofocus className="ds-btn ds-btn-secondary" disabled={busy} onClick={closeHistory}>{text.homeClose}</button></div>
                    </DialogPanel>
                </div>
            </div>
        </PlatformDialog>
        {target && authorized && <ConfirmationDialog open title={text.checkInRemoveQuestion} message={`${formatter.format(new Date(target.timestamp))}\n\n${text.checkInRemoveWarning}`} confirmLabel={text.checkInRemoveVisit} destructive confirmDisabled={busy} onCancel={() => { if (!pending.current) setTarget(null); }} onConfirm={() => void confirmRemoval()} />}
    </>;
}
