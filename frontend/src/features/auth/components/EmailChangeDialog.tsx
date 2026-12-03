import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { useLocale } from '@/shared/i18n/locale';
import { ApiError, captureSessionGeneration, getSessionGeneration } from '@/shared/api/client';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { useChunkReloadBlocker } from '@/shared/platform/chunkRecovery';
import { useAuth } from '../AuthContext';
import { confirmEmailChange, getEmailChangeStatus, requestEmailChange } from '../api';
import ReauthenticateDialog from './ReauthenticateDialog';

type Operation = { kind: 'request'; email: string } | { kind: 'confirm'; token: string };

interface Props {
    accountId: number;
    currentEmail: string;
    onClose: () => void;
    onSaved: () => void;
}

export default function EmailChangeDialog({ accountId, currentEmail, onClose, onSaved }: Props) {
    const { text } = useLocale();
    const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed, refreshUser } = useAuth();
    const authorized = user?.id === accountId && !user.is_superuser && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
    const queryClient = useQueryClient();
    const status = useQuery({
        queryKey: accountQueryKey(accountId, 'auth', 'email-change-status'),
        queryFn: ({ signal }) => getEmailChangeStatus(signal),
        enabled: authorized,
        retry: false,
        networkMode: 'always',
        staleTime: 0,
    });
    const [email, setEmail] = useState('');
    const [destination, setDestination] = useState<string | null>(null);
    const [code, setCode] = useState('');
    const [reauth, setReauth] = useState<Operation | null>(null);
    const [pending, setPending] = useState<Operation['kind'] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [completed, setCompleted] = useState(false);
    const [checkSession] = useState(() => captureSessionGeneration());
    const active = useRef(true);
    const lock = useRef(false);
    useEffect(() => {
        active.current = true;
        return () => { active.current = false; };
    }, []);
    useChunkReloadBlocker(true);

    function close() {
        if (lock.current || pending !== null) return;
        setCode('');
        setEmail('');
        setDestination(null);
        setReauth(null);
        onClose();
    }

    function prepare(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!authorized || lock.current || pending !== null || completed) return;
        setError(null);
        if (destination === null) {
            if (status.isError || status.data !== true) return;
            const address = email.trim();
            if (!address || address === currentEmail) {
                setError(text.emailChangeDifferent);
                return;
            }
            setReauth({ kind: 'request', email: address });
        } else {
            const token = code.trim();
            if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
                setError(text.emailInvalidCode);
                return;
            }
            setReauth({ kind: 'confirm', token });
        }
    }

    async function run(operation: Operation) {
        if (!authorized || lock.current || completed) return;
        lock.current = true;
        setReauth(null);
        setPending(operation.kind);
        setError(null);
        let committed = false;
        try {
            checkSession();
            if (!active.current) return;
            if (operation.kind === 'request') {
                await requestEmailChange(operation.email);
                checkSession();
                if (!active.current) return;
                setDestination(operation.email);
                setCode('');
            } else {
                await confirmEmailChange(operation.token);
                checkSession();
                committed = true;
                if (!active.current) return;
                setCompleted(true);
                setCode('');
                const key = accountQueryKey(accountId, 'auth', 'email-verification');
                await queryClient.cancelQueries({ queryKey: key, exact: true });
                checkSession();
                queryClient.removeQueries({ queryKey: key, exact: true });
                await refreshUser();
                checkSession();
                await queryClient.invalidateQueries({ queryKey: key, exact: true });
                checkSession();
                if (active.current) onSaved();
            }
        } catch (cause) {
            if (!active.current) return;
            try { checkSession(); } catch { return; }
            if (committed) {
                setError(text.emailChangeRefreshFailed);
            } else if (operation.kind === 'confirm' && (!(cause instanceof ApiError) || cause.status >= 500 || cause.status === 0)) {
                // A failed transport does not establish whether the write committed.
                // Re-read the account before allowing another email change.
                setCompleted(true);
                setCode('');
                setError(text.emailChangeUncertain);
                const key = accountQueryKey(accountId, 'auth', 'email-verification');
                await queryClient.cancelQueries({ queryKey: key, exact: true }).catch(() => undefined);
                try {
                    checkSession();
                    await refreshUser();
                    checkSession();
                    await queryClient.invalidateQueries({ queryKey: key, exact: true });
                } catch { /* The existing session recovery UI handles refresh errors. */ }
            } else {
                setError(cause instanceof ApiError ? cause.message : text.emailChangeFailed);
            }
        } finally {
            lock.current = false;
            if (active.current) setPending(null);
        }
    }

    if (!authorized) return null;
    if (reauth) return <ReauthenticateDialog onClose={() => setReauth(null)} onConfirmed={() => void run(reauth)} />;
    return <PlatformDialog open onClose={close} className="relative z-50">
        <div aria-hidden="true" className="workspace-scrim" />
        <div className="ds-dialog-viewport overflow-y-auto md:p-4">
            <div className="flex min-h-full items-end justify-center md:items-center">
                <DialogPanel className="ds-modal w-full max-w-lg space-y-4 rounded-t-xl rounded-b-none md:rounded-xl" aria-busy={pending !== null}>
                    <div className="flex items-center justify-between gap-3">
                        <DialogTitle className="ds-h2">{text.emailChangeTitle}</DialogTitle>
                        <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.homeClose} disabled={pending !== null} onClick={close}><XMarkIcon className="size-4" aria-hidden="true" /></button>
                    </div>
                    <p className="ds-body-text wrap-anywhere">{text.emailChangeCurrent.replace('{email}', () => currentEmail)}</p>
                    <p className="ds-meta">{text.emailChangeHelp}</p>
                    {error && <p role="alert" className="ds-alert">{error}</p>}
                    {completed ? <button type="button" className="ds-btn ds-btn-secondary" disabled={pending !== null} onClick={close}>{text.homeClose}</button> : <form className="ds-form" onSubmit={prepare}>
                        {destination === null ? <>
                            <div className="ds-field">
                                <label htmlFor="email-change-address" className="ds-label">{text.emailChangeNewAddress}</label>
                                <input id="email-change-address" data-autofocus type="email" autoComplete="email" enterKeyHint="next" autoCapitalize="none" spellCheck={false} required maxLength={254} className="ds-input" value={email} disabled={pending !== null} onChange={event => { setEmail(event.target.value); setError(null); }} />
                            </div>
                            {status.isError ? <div className="space-y-2"><p role="alert" className="ds-meta">{text.emailChangeStatusFailed}</p><button type="button" className="ds-btn ds-btn-secondary" disabled={status.isFetching} onClick={() => void status.refetch()}>{text.homeTryAgain}</button></div> : status.isPending ? <p role="status" className="ds-meta">{text.emailChecking}</p> : status.data !== true ? <p role="status" className="ds-meta">{text.emailChangeUnavailable}</p> : null}
                        </> : <>
                            <p role="status" className="ds-body-text wrap-anywhere">{text.emailChangeCodeRequested.replace('{email}', () => destination)}</p>
                            <div className="ds-field">
                                <label htmlFor="email-change-code" className="ds-label">{text.emailVerificationCode}</label>
                                <input id="email-change-code" data-autofocus type="text" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} enterKeyHint="go" required maxLength={43} className="ds-input" value={code} disabled={pending !== null} onChange={event => { setCode(event.target.value); setError(null); }} />
                            </div>
                        </>}
                        <div className="ds-form-footer">
                            {destination !== null && <button type="button" className="ds-btn ds-btn-secondary" disabled={pending !== null} onClick={() => { setDestination(null); setCode(''); setError(null); }}>{text.emailChangeStartOver}</button>}
                            <button type="submit" className="ds-btn ds-btn-primary" disabled={pending !== null || (destination === null ? status.isError || status.data !== true || !email.trim() : !code.trim())}>{pending !== null ? text.reauthConfirming : destination === null ? text.emailSendCode : text.emailChangeConfirm}</button>
                        </div>
                    </form>}
                </DialogPanel>
            </div>
        </div>
    </PlatformDialog>;
}
