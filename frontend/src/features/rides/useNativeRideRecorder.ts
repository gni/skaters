import { useCallback, useEffect, useRef, useState } from 'react';
import { platformLifecycle } from '@/shared/platform';
import { captureSessionGeneration } from '@/shared/api/client';
import type { NativeRideDraft, NativeRideInventory, NativeRideStartResult } from '@/shared/platform/native/recording';
import type { NativeRideClient } from './nativeRecording';

export type NativeRideOperation = 'start' | 'stop' | 'upload' | 'discard';

export function useNativeRideRecorder(client: NativeRideClient) {
    const [draft, setDraft] = useState<NativeRideDraft | null>(null);
    const [inventory, setInventory] = useState<NativeRideInventory | null>(null);
    const selectedRideId = useRef<string | null>(null);
    const [ready, setReady] = useState(false);
    const [statusFailed, setStatusFailed] = useState(false);
    const [reading, setReading] = useState(false);
    const [operation, setOperation] = useState<NativeRideOperation | null>(null);
    const [operationFailed, setOperationFailed] = useState<NativeRideOperation | null>(null);
    const mounted = useRef(false);
    const lifetime = useRef(0);
    const pending = useRef(false);
    const activeRead = useRef<AbortController | null>(null);
    const lastSnapshot = useRef<NativeRideDraft | null>(null);
    const workspaceSession = useRef<ReturnType<typeof captureSessionGeneration> | null>(null);

    const clearSessionSnapshot = useCallback(() => {
        lastSnapshot.current = null;
        selectedRideId.current = null;
        setInventory(null);
        setDraft(null);
        setReady(false);
        setStatusFailed(true);
        setOperationFailed(null);
    }, []);

    const refresh = useCallback(async (verify = false): Promise<boolean> => {
        const checkSession = workspaceSession.current;
        if (!mounted.current || activeRead.current || !checkSession) return false;
        try { checkSession(); } catch {
            clearSessionSnapshot();
            return false;
        }
        const controller = new AbortController();
        activeRead.current = controller;
        setReading(true);
        try {
            const nextInventory = await client.inventory(controller.signal, verify);
            if (!mounted.current || controller.signal.aborted || workspaceSession.current !== checkSession) return false;
            checkSession();
            const active = nextInventory.drafts.find(item => item.stoppedAt === null);
            const selected = active ?? nextInventory.drafts.find(item => item.clientRideId === selectedRideId.current) ?? nextInventory.drafts[0];
            const previous = lastSnapshot.current;
            if (selected && previous?.clientRideId === selected.clientRideId && selected.revision < previous.revision) {
                throw new Error('Recording inventory revision regressed');
            }
            let snapshot: { draft: NativeRideDraft | null };
            if (!selected) {
                snapshot = { draft: null };
            } else if (!verify && previous?.clientRideId === selected.clientRideId && previous.revision === selected.revision) {
                snapshot = { draft: previous };
            } else {
                snapshot = await client.detail(selected.clientRideId, controller.signal);
            }
            if (!mounted.current || controller.signal.aborted || workspaceSession.current !== checkSession) return false;
            checkSession();
            if (selected && (!snapshot.draft || snapshot.draft.clientRideId !== selected.clientRideId || snapshot.draft.revision < selected.revision)) {
                throw new Error('Recording inventory changed during retrieval');
            }
            if (selected?.stoppedAt !== null && snapshot.draft?.isRecording) {
                throw new Error('Inconsistent recording state');
            }
            const currentDraft = snapshot.draft;
            if (selected && currentDraft && (selected.startedAt !== currentDraft.startedAt ||
                (selected.revision === currentDraft.revision && (selected.stoppedAt !== currentDraft.stoppedAt ||
                    selected.title !== currentDraft.title || selected.uploadFrozen !== currentDraft.uploadFrozen ||
                    selected.pointCount !== currentDraft.path.length)))) {
                throw new Error('Inconsistent recording revision');
            }
            selectedRideId.current = currentDraft?.clientRideId ?? null;
            setInventory(currentDraft ? {
                canStart: nextInventory.canStart && !currentDraft.isRecording,
                canStartLocal: nextInventory.canStartLocal && !currentDraft.isRecording,
                drafts: nextInventory.drafts.map(item => item.clientRideId === currentDraft.clientRideId ? {
                    clientRideId: currentDraft.clientRideId,
                    startedAt: currentDraft.startedAt,
                    stoppedAt: currentDraft.stoppedAt,
                    revision: currentDraft.revision,
                    title: currentDraft.title,
                    uploadFrozen: currentDraft.uploadFrozen,
                    pointCount: currentDraft.path.length,
                } : item),
            } : nextInventory);
            lastSnapshot.current = snapshot.draft;
            setDraft(snapshot.draft);
            setReady(true);
            setStatusFailed(false);
            return true;
        } catch {
            if (mounted.current && !controller.signal.aborted && workspaceSession.current === checkSession) {
                try {
                    checkSession();
                    // Recovery must obtain a complete snapshot after an uncertain read.
                    lastSnapshot.current = null;
                    // A storage or transport failure does not prove that GPS stopped.
                    setStatusFailed(true);
                } catch {
                    clearSessionSnapshot();
                }
            }
            return false;
        } finally {
            if (activeRead.current === controller) {
                activeRead.current = null;
                if (mounted.current) setReading(false);
            }
        }
    }, [client, clearSessionSnapshot]);

    useEffect(() => {
        mounted.current = true;
        lifetime.current += 1;
        workspaceSession.current = captureSessionGeneration();
        lastSnapshot.current = null;
        selectedRideId.current = null;
        setInventory(null);
        setReady(false);
        setDraft(null);
        setStatusFailed(false);
        setReading(false);
        setOperation(null);
        setOperationFailed(null);
        void refresh();
        return () => {
            mounted.current = false;
            lifetime.current += 1;
            workspaceSession.current = null;
            lastSnapshot.current = null;
            selectedRideId.current = null;
            activeRead.current?.abort();
            activeRead.current = null;
            // Native recording owns its lifecycle; never stop it during UI cleanup.
        };
    }, [refresh]);

    useEffect(() => {
        const update = () => {
            if (!pending.current && !platformLifecycle.isHidden()) void refresh();
        };
        let timer: number | undefined;
        const stopTimer = () => {
            if (timer !== undefined) window.clearInterval(timer);
            timer = undefined;
        };
        const configureTimer = () => {
            stopTimer();
            if (!platformLifecycle.isHidden()) {
                const delay = statusFailed ? 10000 : draft?.isRecording ? 2000 : 15000;
                timer = window.setInterval(update, delay);
            }
        };
        const unsubscribe = platformLifecycle.onVisibilityChange(() => {
            configureTimer();
            update();
        });
        configureTimer();
        return () => {
            unsubscribe();
            stopTimer();
        };
    }, [draft?.isRecording, statusFailed, refresh]);

    async function run<T>(kind: NativeRideOperation, action: (assertCurrent: () => void) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
        if (!mounted.current || pending.current) return { ok: false };
        const generation = lifetime.current;
        const current = () => mounted.current && lifetime.current === generation;
        const checkSession = workspaceSession.current;
        if (!checkSession) return { ok: false };
        const assertCurrent = () => {
            if (!current() || workspaceSession.current !== checkSession) throw new Error('Recording workspace changed');
            checkSession();
        };
        try { assertCurrent(); } catch {
            clearSessionSnapshot();
            return { ok: false };
        }
        pending.current = true;
        lastSnapshot.current = null;
        activeRead.current?.abort();
        activeRead.current = null;
        setReading(false);
        setOperation(kind);
        setOperationFailed(null);
        let result: { ok: true; value: T } | { ok: false } = { ok: false };
        try {
            assertCurrent();
            const value = await action(assertCurrent);
            assertCurrent();
            result = { ok: true, value };
        } catch {
            if (current()) setOperationFailed(kind);
        } finally {
            if (current()) {
                let sameSession = true;
                try { checkSession(); } catch { sameSession = false; }
                if (sameSession) {
                    // A failed response may follow a successful native commit.
                    // Reconcile only within the original authenticated session.
                    await refresh();
                }
                if (current()) {
                    try { checkSession(); } catch {
                        clearSessionSnapshot();
                    }
                    setOperation(null);
                }
            }
            pending.current = false;
        }
        try {
            assertCurrent();
            return result;
        } catch {
            return { ok: false };
        }
    }

    async function retryStatus(): Promise<boolean> {
        if (!mounted.current || pending.current || activeRead.current) return false;
        const generation = lifetime.current;
        const checkSession = workspaceSession.current;
        if (!checkSession) return false;
        try { checkSession(); } catch {
            clearSessionSnapshot();
            return false;
        }
        lastSnapshot.current = null;
        if (await refresh()) return true;
        if (!mounted.current || lifetime.current !== generation || workspaceSession.current !== checkSession || pending.current || activeRead.current) return false;
        try { checkSession(); } catch {
            clearSessionSnapshot();
            return false;
        }
        return refresh(true);
    }

    async function selectDraft(clientRideId: string): Promise<boolean> {
        if (!mounted.current || pending.current || activeRead.current || statusFailed || !ready ||
            inventory?.drafts.some(item => item.stoppedAt === null) ||
            !inventory?.drafts.some(item => item.clientRideId === clientRideId)) return false;
        if (draft?.clientRideId === clientRideId) return true;
        selectedRideId.current = clientRideId;
        lastSnapshot.current = null;
        setReady(false);
        setDraft(null);
        setOperationFailed(null);
        return refresh();
    }

    function rememberStarted(result: NativeRideStartResult) {
        if (!mounted.current || !workspaceSession.current) return;
        try { workspaceSession.current(); } catch {
            clearSessionSnapshot();
            return;
        }
        selectedRideId.current = result.clientRideId;
        setInventory(null);
        setDraft({
            clientRideId: result.clientRideId,
            startedAt: result.startedAt,
            stoppedAt: null,
            stopReason: null,
            updatedAt: result.startedAt,
            revision: 0,
            title: '',
            path: [],
            isRecording: true,
            canUpload: false,
            uploadFrozen: false,
        });
        // This is an acknowledged start, not a reconciled database snapshot.
        setStatusFailed(true);
    }

    return {
        draft, inventory, ready, statusFailed, reading, operation, operationFailed, rememberStarted, retryStatus, selectDraft,
        refresh: (verify = false) => pending.current ? Promise.resolve(false) : refresh(verify),
        run,
    };
}
