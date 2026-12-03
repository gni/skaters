import { useLocale } from '@/shared/i18n/locale';
import { CheckBadgeIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { SettingsRow } from '@/shared/ui/SettingsSection';
import { useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { captureSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { useAuth } from '../AuthContext';
import { confirmEmailVerification, getEmailVerificationStatus, requestEmailVerification } from '../api';

export default function EmailVerificationPanel(props: { email: string; disabled: boolean }) {
  const { user, sessionCheckFailed } = useAuth();
  if (!user || sessionCheckFailed) return null;
  return <VerificationForm key={user.id} accountId={user.id} {...props} />;
}

export function useEmailVerificationStatus(accountId: number) {
  return useQuery({
    queryKey: accountQueryKey(accountId, 'auth', 'email-verification'),
    queryFn: ({ signal }) => getEmailVerificationStatus(signal),
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

function VerificationForm({ email, disabled, accountId }: { email: string; disabled: boolean; accountId: number }) {
  const { text } = useLocale();
  const queryClient = useQueryClient();
  const queryKey = accountQueryKey(accountId, 'auth', 'email-verification');
  const statusQuery = useEmailVerificationStatus(accountId);
  const status = statusQuery.isError ? null : statusQuery.data ?? null;
  const [pending, setPending] = useState<'request' | 'confirm' | null>(null);
  const mutationLock = useRef(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<{ detail: string } | 'emailStatusFailed' | 'emailInvalidCode' | 'emailSendFailed' | 'emailVerifyFailed' | null>(null);
  const [notice, setNotice] = useState(false);
  const [open, setOpen] = useState(false);

  const displayedError = error ?? (statusQuery.isError ? { detail: rateLimitedErrorMessage(statusQuery.error, text.emailStatusFailed) } : null);

  async function requestCode() {
    if (disabled || mutationLock.current || pending || !status?.delivery_available || status.verified) return;
    mutationLock.current = true;
    setPending('request');
    setError(null);
    setNotice(false);
    try {
      const checkSession = captureSessionGeneration();
      await requestEmailVerification();
      checkSession();
      setCode('');
      setNotice(true);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? { detail: cause.message } : 'emailSendFailed');
    } finally {
      mutationLock.current = false;
      setPending(null);
    }
  }

  async function confirmCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || mutationLock.current || pending || !status || status.verified) return;
    setError(null);
    setNotice(false);
    const token = code.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      setError('emailInvalidCode');
      return;
    }
    mutationLock.current = true;
    setPending('confirm');
    try {
      const checkSession = captureSessionGeneration();
      await confirmEmailVerification(token);
      checkSession();
      setCode('');
      queryClient.setQueryData<typeof statusQuery.data>(queryKey, previous => previous ? { ...previous, verified: true } : undefined);
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? { detail: cause.message } : 'emailVerifyFailed');
    } finally {
      mutationLock.current = false;
      setPending(null);
    }
  }

  function closeDialog() {
    if (mutationLock.current || pending !== null) return;
    setOpen(false);
    setCode('');
    setError(null);
  }

  return <>
    <SettingsRow label={text.profileEmailAddress} description={<>
      <span className="wrap-anywhere">{email}</span>
      {status && <span role="status" className={status.verified ? 'text-success' : undefined}> · {status.verified ? text.profileEmailVerifiedShort : text.profileEmailUnverifiedShort}</span>}
      {!status && <span role={statusQuery.isError && !statusQuery.isFetching ? 'alert' : 'status'} className="block">{statusQuery.isFetching ? text.emailChecking : statusQuery.isError ? rateLimitedErrorMessage(statusQuery.error, text.emailStatusFailed) : text.emailChecking}</span>}
      {status && statusQuery.isRefetching && <span role="status" className="block ds-meta">{text.refreshingContent}</span>}
    </>}>
      {status?.verified ? <CheckBadgeIcon className="size-4 shrink-0 text-success" aria-hidden="true" /> : status ? <button type="button" className="ds-btn ds-btn-secondary" aria-haspopup="dialog" disabled={disabled || pending !== null} onClick={() => setOpen(true)}>{text.profileVerifyShort}</button> : statusQuery.isError ? <button type="button" className="ds-btn ds-btn-secondary" disabled={disabled || statusQuery.isFetching} onClick={() => { setError(null); void statusQuery.refetch(); }}>{text.homeTryAgain}</button> : null}
    </SettingsRow>
    <PlatformDialog open={open} onClose={closeDialog} className="relative z-50">
      <div aria-hidden="true" className="workspace-scrim" />
      <div className="ds-dialog-viewport overflow-y-auto md:p-4">
        <div className="flex min-h-full items-end justify-center md:items-center">
          <DialogPanel className="ds-modal w-full max-w-lg space-y-4 rounded-t-xl rounded-b-none md:rounded-xl" aria-busy={pending !== null}>
            <div className="flex items-center justify-between gap-3">
              <DialogTitle className="ds-h2">{text.emailVerifyHeading}</DialogTitle>
              <button type="button" data-autofocus aria-label={text.homeClose} disabled={pending !== null} onClick={closeDialog} className="ds-btn ds-btn-icon ds-btn-ghost"><XMarkIcon className="size-4" aria-hidden="true" /></button>
            </div>
            {displayedError && <p role="alert" className="ds-alert">{typeof displayedError === 'string' ? text[displayedError] : displayedError.detail}</p>}
            {!status && (statusQuery.isError ? <button type="button" className="ds-btn ds-btn-secondary" disabled={disabled || statusQuery.isFetching} onClick={() => { setError(null); void statusQuery.refetch(); }}>{text.homeTryAgain}</button> : <p role="status" className="ds-meta">{text.emailChecking}</p>)}
            {status?.verified && <p role="status" className="text-sm text-success">{text.emailVerified}</p>}
            {status && !status.verified && <>
              <p className="wrap-anywhere text-sm text-ink-muted">{text.emailUnverified.replace('{email}', () => email)}</p>
              {status.delivery_available ? <button type="button" className="ds-btn ds-btn-secondary" disabled={disabled || pending !== null} onClick={() => void requestCode()}>{pending === 'request' ? text.emailSendingCode : text.emailSendCode}</button> : <p className="text-sm text-ink-muted">{text.emailSendingUnavailable}</p>}
              {notice && <p role="status" className="text-sm text-ink-muted">{text.emailCodeSent}</p>}
              <form onSubmit={confirmCode} className="ds-form">
                <div className="ds-field">
                  <label htmlFor="profile-verification-code" className="ds-label">{text.emailVerificationCode}</label>
                  <input id="profile-verification-code" type="text" inputMode="text" enterKeyHint="done" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required value={code} onChange={event => setCode(event.target.value)} disabled={disabled || pending !== null} className="ds-input" />
                </div>
                <div className="flex justify-end"><button type="submit" className="ds-btn ds-btn-primary" disabled={disabled || pending !== null}>{pending === 'confirm' ? text.emailVerifying : text.emailVerify}</button></div>
              </form>
            </>}
          </DialogPanel>
        </div>
      </div>
    </PlatformDialog>
  </>;
}
