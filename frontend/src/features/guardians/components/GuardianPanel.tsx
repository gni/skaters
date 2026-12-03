import { useLocale } from '@/shared/i18n/locale';
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { ApiError, captureSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { useDelayedLoading } from '@/shared/ui/useDelayedLoading';
import { ReauthenticateDialog, useAuth } from '@/features/auth';
import { ConfirmationDialog } from '@/shared/ui/ConfirmationDialog';
import { ToastNotice } from '@/shared/ui/ToastRegion';
import { ArrowPathIcon, ClipboardDocumentIcon, KeyIcon } from '@heroicons/react/24/outline';
import * as api from '../api';
import type { GuardianInvitation, GuardianPairing } from '../api';

const button = 'ds-btn ds-btn-secondary';

export default function GuardianPanel({ isYouth }: { isYouth: boolean }) {
  const { user, sessionEpoch, sessionCheckFailed } = useAuth();
  if (!user || sessionEpoch === null || sessionCheckFailed) return null;
  return <GuardianPairings key={`${user.id}:${sessionEpoch}`} accountId={user.id} isYouth={isYouth} />;
}

function GuardianPairings({ accountId, isYouth }: { accountId: number; isYouth: boolean }) {
  const { language, text } = useLocale();
  const pairingsQuery = useQuery({
    queryKey: accountQueryKey(accountId, 'guardians', 'pairings'),
    queryFn: ({ signal }) => api.getGuardianPairings(accountId, isYouth, signal),
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const pairings = pairingsQuery.isError ? [] : pairingsQuery.data ?? [];
  const [invitation, setInvitation] = useState<GuardianInvitation | null>(null);
  const [code, setCode] = useState('');
  const [actionPending, setBusy] = useState(false);
  const mutationLock = useRef(false);
  const [confirmIdentity, setConfirmIdentity] = useState(false);
  const [removal, setRemoval] = useState<{ pairing: GuardianPairing; checkSession: () => void } | null>(null);
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const busy = actionPending || pairingsQuery.isFetching;
  const [error, setError] = useState<'guardianLoadFailed' | 'guardianUpdateFailed' | 'guardianRecentAuthRequired' | { detail: string } | null>(null);
  const [notice, setNotice] = useState<{ kind: 'copied' } | { kind: 'copyUnavailable' } | { kind: 'requested'; username: string | null } | null>(null);

  const initialLoading = pairingsQuery.isPending && pairingsQuery.isFetching;
  const showSkeleton = useDelayedLoading(initialLoading);
  const displayedError = error ?? (pairingsQuery.isError ? { detail: rateLimitedErrorMessage(pairingsQuery.error, text.guardianLoadFailed) } : null);

  async function refresh() {
    const checkSession = captureSessionGeneration();
    const { data } = await pairingsQuery.refetch({ throwOnError: true });
    checkSession();
    if (!data?.some(row => row.status === 'invited')) setInvitation(null);
  }

  async function run(action: () => Promise<void>, refreshAfterAction = true) {
    if (mutationLock.current || busy) return;
    mutationLock.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    setIdentityConfirmed(false);
    try {
      const checkSession = captureSessionGeneration();
      await action();
      checkSession();
      if (refreshAfterAction) await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.detail === 'recent_auth_required') {
        setConfirmIdentity(true);
      } else {
        setError({ detail: rateLimitedErrorMessage(err, err instanceof Error && err.message ? err.message : text.guardianUpdateFailed) });
      }
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  }

  function remove(pairing: GuardianPairing) {
    if (mutationLock.current || busy || removal) return;
    setRemoval({ pairing, checkSession: captureSessionGeneration() });
  }

  function confirmRemoval() {
    if (!removal || mutationLock.current || busy) return;
    const { pairing, checkSession } = removal;
    setRemoval(null);
    if (!pairings.some(current => current.skater_id === pairing.skater_id && current.status === pairing.status && current.request_id === pairing.request_id && current.username === pairing.username)) {
      setError('guardianUpdateFailed');
      return;
    }
    void run(async () => {
      checkSession();
      await api.removeGuardianPairing(pairing.skater_id);
      setInvitation(null);
    });
  }

  const canInvite = pairingsQuery.isSuccess && !pairings.some(pairing => pairing.status !== 'invited');
  return (
    <section className="ds-guardian-panel ds-settings-section" aria-labelledby="guardian-links-title">
      {removal && <ConfirmationDialog open title={text.guardianLinks} message={removal.pairing.status === 'linked' ? text.guardianRemoveConfirm : text.guardianCancelConfirm} confirmLabel={removal.pairing.status === 'linked' ? text.guardianUnlink : removal.pairing.status === 'invited' ? text.guardianCancelCode : isYouth ? text.guardianDecline : text.guardianCancelRequest} destructive confirmDisabled={busy} onCancel={() => setRemoval(null)} onConfirm={confirmRemoval} />}
      <header className="ds-settings-heading">
        <h2 id="guardian-links-title">{text.guardianLinks}</h2>
        <button type="button" className="ds-btn ds-btn-ghost" disabled={busy} onClick={() => void run(refresh, false)}><ArrowPathIcon className="size-4 shrink-0" aria-hidden="true" />{text.guardianRefresh}</button>
      </header>
      {confirmIdentity && <ReauthenticateDialog
        onClose={() => setConfirmIdentity(false)}
        onConfirmed={() => {
          setConfirmIdentity(false);
          setIdentityConfirmed(true);
        }}
      />}
      <div className="ds-settings-group">
      <div className="ds-settings-block space-y-3">
        <p className="ds-settings-helper">{isYouth ? text.guardianYouthHelp : text.guardianAdultHelp}</p>
      {identityConfirmed && <p role="status" className="text-sm text-success">{text.reauthConfirmed}</p>}
      {displayedError && <p role="alert" className="ds-alert text-sm">{typeof displayedError === 'string' ? text[displayedError] : displayedError.detail}</p>}
      {notice?.kind === 'copyUnavailable' && <p role="status" className="text-sm text-ink-muted">{text.guardianCopyUnavailable}</p>}
      {notice && notice.kind !== 'copyUnavailable' && <ToastNotice kind="success" message={notice.kind === 'copied' ? text.guardianCopied : notice.username === null ? text.guardianRequestSentGeneric : text.guardianRequestSent.replace('{username}', () => notice.username ?? '')} />}
      {busy && <p role="status" className="text-sm text-ink-muted">{text.guardianUpdating}</p>}
      {initialLoading && <div aria-hidden="true" className="space-y-3" data-loading-placeholder={showSkeleton ? undefined : 'waiting'}><span className="ds-skeleton block h-4 w-2/3" /><span className="ds-skeleton block h-3 w-1/2" /></div>}
      {!busy && !displayedError && pairingsQuery.isSuccess && pairings.length === 0 && <p className="ds-empty-state">{text.guardianEmpty}</p>}
      {isYouth && canInvite && (
        <button type="button" className={invitation ? button : 'ds-btn ds-btn-primary'} disabled={busy} onClick={() => void run(async () => setInvitation(await api.createGuardianInvite()))}>
          <KeyIcon className="size-4 shrink-0" aria-hidden="true" />{invitation ? text.guardianReplaceCode : text.guardianCreateCode}
        </button>
      )}
      {invitation && pairingsQuery.isSuccess && (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm tabular-nums">{text.guardianCodeExpiry.replace('{time}', () => new Date(invitation.expires_at).toLocaleTimeString(language))}</p>
          <label className="block space-y-1 text-sm"><span>{text.guardianCodeLabel}</span><input aria-label={text.guardianCodeLabel} className="ds-input w-full text-lg font-mono" readOnly value={invitation.code} onFocus={event => event.currentTarget.select()} /></label>
          <button type="button" className={button} disabled={busy} onClick={() => void run(async () => {
            try {
              if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
              await navigator.clipboard.writeText(invitation.code);
              setNotice({ kind: 'copied' });
            } catch {
              setNotice({ kind: 'copyUnavailable' });
            }
          }, false)}><ClipboardDocumentIcon className="size-4 shrink-0" aria-hidden="true" />{text.guardianCopy}</button>
        </div>
      )}
      {!isYouth && (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const result = await api.claimGuardianInvite(code.trim(), accountId);
            setCode('');
            setNotice({ kind: 'requested', username: result.username ?? null });
          });
        }}>
          <label className="ds-label" htmlFor="guardian-code">{text.guardianCodeLabel}</label>
          <div className="ds-guardian-claim">
            <input id="guardian-code" className="ds-input min-w-0 font-mono" inputMode="text" enterKeyHint="go" value={code} disabled={busy}
              onChange={(event) => setCode(event.target.value)} maxLength={24} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
            <button type="submit" className="ds-btn ds-btn-primary" disabled={busy || !/^[A-Za-z0-9_-]{24}$/.test(code.trim())}>{text.guardianRequest}</button>
          </div>
        </form>
      )}
      </div>
      {pairings.map((pairing) => (
        <div key={pairing.skater_id} className="ds-settings-block space-y-2">
          <p className="wrap-anywhere font-medium">{pairing.username ?? (pairing.status === 'invited' ? text.guardianWaitingForCode : text.guardianAccountUnavailable)}</p>
          {pairing.status === 'pending' && <p className="text-sm">{isYouth ? text.guardianApproveHelp : text.guardianWaitingApproval}</p>}
          {pairing.status === 'linked' && <p className="text-sm">{isYouth ? text.guardianAdultLinked : text.guardianSkaterLinked}</p>}
          {pairing.check_in && <p className="text-sm">{text.guardianSharedVisit.replace(/\{(park|date)\}/g, (_, field) => field === 'park' ? pairing.check_in!.park_name : new Date(pairing.check_in!.checked_in_at).toLocaleString(language))}</p>}
          <div className="flex flex-wrap gap-2">
            {isYouth && pairing.status === 'pending' && pairing.request_id && pairing.username && (
              <button type="button" className="ds-btn ds-btn-primary" disabled={busy} onClick={() => {
                const requestId = pairing.request_id;
                const username = pairing.username;
                if (requestId && username) void run(async () => { await api.confirmGuardian(requestId, username, accountId); });
              }}>{text.guardianApprove.replace('{username}', () => pairing.username ?? '')}</button>
            )}
            <button type="button" className={`ds-btn ${pairing.status === 'linked' ? 'ds-btn-danger' : 'ds-btn-ghost'}`} disabled={busy} onClick={() => remove(pairing)}>
              {pairing.status === 'linked' ? text.guardianUnlink : pairing.status === 'invited' ? text.guardianCancelCode : isYouth ? text.guardianDecline : text.guardianCancelRequest}
            </button>
          </div>
        </div>
      ))}
      </div>
    </section>
  );
}
