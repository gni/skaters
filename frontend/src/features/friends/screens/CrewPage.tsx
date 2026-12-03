import { FriendPagesButton } from '../index';
import AccountReportDialog from '../components/AccountReportDialog';
import { firstGrapheme } from '@/shared/utils/unicode';
import { useLocale } from '@/shared/i18n/locale';
import { useEffect, useRef, useState } from 'react';
import { infiniteQueryOptions, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { captureSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import type { FormEvent } from 'react';
import { DialogPanel, DialogTitle, Menu, MenuButton, MenuItems, MenuItem } from '@headlessui/react';
import { EllipsisHorizontalIcon, UserPlusIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import './crew.css';
import { PlatformDialog as Dialog } from '@/shared/ui/PlatformDialog';
import { ConfirmationDialog } from '@/shared/ui/ConfirmationDialog';
import { ToastNotice } from '@/shared/ui/ToastRegion';
import { SearchField } from '@/shared/ui/SearchField';
import { InfoHint } from '@/shared/ui/InfoHint';
import { ToggleSwitch } from '@/shared/ui/ToggleSwitch';
import { useDelayedLoading } from '@/shared/ui/useDelayedLoading';
import { Link } from 'react-router-dom';
import { useAuth } from '@/features/auth';
import { useLocation, broadcastStatusMessage, isBroadcastFailure } from '@/features/location';
import * as api from '../index';
import { revokeLocationShare, shareLocationWithFriend } from '@/features/location';

type CrewMessageKey = keyof ReturnType<typeof useLocale>['text'];
type CrewMessage = { key: CrewMessageKey; handle?: string } | { detail: string };

const row = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3';

function useAccessClock(expirations: readonly { expires_at: string }[]) {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const now = Date.now();
    const next = expirations.reduce((earliest, share) => {
      const expiry = Date.parse(share.expires_at);
      return Number.isFinite(expiry) && expiry > now ? Math.min(earliest, expiry) : earliest;
    }, Infinity);
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.min(next - now + 20, 2147483647));
    return () => window.clearTimeout(timer);
  }, [expirations, clock]);
  return Math.max(clock, Date.now());
}

import { useCapabilities } from '@/shared/api/CapabilitiesContext';

function blockedAccountsOptions(accountId: number) {
  return infiniteQueryOptions({
    queryKey: accountQueryKey(accountId, 'friends', 'blocked'),
    queryFn: ({ pageParam, signal }) => api.getBlockedAccounts(accountId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextAfter ?? undefined,
    retry: false,
    networkMode: 'always',
  });
}

export default function CrewPage() {
  const { user, sessionEpoch, sessionCheckFailed } = useAuth();
  if (!user || sessionEpoch === null || sessionCheckFailed) return null;
  return <CrewForAccount key={`${user.id}:${sessionEpoch}`} accountId={user.id} />;
}

function CrewForAccount({ accountId }: { accountId: number }) {
  const { language, text } = useLocale();
  const queryClient = useQueryClient();
  const blocksQuery = useInfiniteQuery({ ...blockedAccountsOptions(accountId), enabled: false });
  const capabilities = useCapabilities();
  const liveLocationEnabled = capabilities?.live_location === true;
  const guardianPairingEnabled = capabilities?.guardian_pairing === true;
  const { user, friendsData, friendsLoading, hasMoreFriends, viewers, viewersUnavailable, viewersLoading, refreshUser, isLoading } = useAuth();
  const hasUsername = Boolean(user?.profile?.username);
  const showFriendsSkeleton = useDelayedLoading(!isLoading && friendsLoading && !user?.is_youth);
  const { isBroadcasting, broadcastStatus, startBroadcasting, captureBroadcastStart, stopBroadcasting, liveLocationAvailable, broadcastAvailable, canStartBroadcasting, connectionStatus } = useLocation();
  const [broadcastStart, setBroadcastStart] = useState<{ friendId: number; grantId: number; expiresAt: string; isCurrent: () => boolean } | null>(null);
  const [grantStartPending, setGrantStartPending] = useState(false);
  const [adding, setAdding] = useState(false);
  const [username, setUsername] = useState('');
  const [requestError, setRequestError] = useState<CrewMessage | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const mutationLock = useRef(false);
  const previousPending = useRef<string | null>(null);
  useEffect(() => {
    const completed = previousPending.current;
    previousPending.current = pending;
    if (pending !== null || !completed || !/^(remove-friend|cancel-request|block|unblock)-/.test(completed)) return;
    if (document.activeElement === document.body) {
      document.getElementById('crew-friends')?.focus({ preventScroll: true });
      if (document.activeElement === document.body) document.getElementById('crew-title')?.focus({ preventScroll: true });
    }
  }, [pending]);

  function actionButtonState(key: string, unavailable = false) {
    return {
      disabled: unavailable || pending !== null,
      'aria-busy': pending === key,
      'data-action-waiting': !unavailable && pending !== null && pending !== key ? 'true' : undefined,
    };
  }
  const [confirmation, setConfirmation] = useState<{ title: string; message: string; action: () => void } | null>(null);
  const [reportTarget, setReportTarget] = useState<{ id: number; username: string | null } | null>(null);
  function reportButton(account: { id: number; profile: { username: string | null } }) {
    return <button type="button" className="ds-btn ds-btn-ghost" disabled={pending !== null || !user || user.is_youth || user.is_superuser} onClick={() => setReportTarget({ id: account.id, username: account.profile.username })}>{text.crewReportAccount}</button>;
  }
  const blockedAccounts = blocksQuery.isError && !blocksQuery.isFetchNextPageError
    ? null
    : blocksQuery.data?.pages.flatMap(page => page.items) ?? null;
  const nextBlockedAfter = blockedAccounts === null
    ? null : blocksQuery.data?.pages.at(-1)?.nextAfter ?? null;

  async function refreshBlocks() {
    await queryClient.fetchInfiniteQuery({ ...blockedAccountsOptions(accountId), pages: 1 });
  }
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'success'; message: CrewMessage } | null>(null);

  useEffect(() => {
    if (!broadcastStart || pending !== null) return;
    if (!broadcastStart.isCurrent() || isBroadcasting) {
      setBroadcastStart(null);
      return;
    }
    if (viewersUnavailable || viewersLoading) {
      setBroadcastStart(null);
      return;
    }
    const confirmed = viewers.some(share => share.viewer.id === broadcastStart.friendId && share.id === broadcastStart.grantId && share.expires_at === broadcastStart.expiresAt && Date.parse(share.expires_at) > Date.now());
    if (!confirmed) return;
    setBroadcastStart(null);
    if (viewers.filter(share => Date.parse(share.expires_at) > Date.now()).length !== 1) return;
    if (!startBroadcasting(broadcastStart.grantId)) setFeedback({ kind: 'error', message: { key: 'crewShareStartFailed' } });
  }, [broadcastStart, pending, isBroadcasting, viewersUnavailable, viewersLoading, viewers, startBroadcasting]);

  useEffect(() => {
    if (!broadcastStart) return;
    const timer = window.setTimeout(() => {
      setBroadcastStart(null);
      if (broadcastStart.isCurrent()) setFeedback({ kind: 'error', message: { key: 'crewShareStartFailed' } });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [broadcastStart]);

  function renderMessage(message: CrewMessage) {
    if ('detail' in message) return message.detail;
    const { handle } = message;
    return handle === undefined ? text[message.key] : text[message.key].replace('{handle}', () => handle);
  }

  async function run(key: string, action: () => Promise<unknown>, success: CrewMessageKey | CrewMessage | null, failure: CrewMessageKey, revokedFriendId?: number, afterRefresh?: () => void) {
    if (mutationLock.current) return;
    mutationLock.current = true;
    setBroadcastStart(null);
    setPending(key);
    setFeedback(null);
    try {
      const checkSession = captureSessionGeneration();
      await action();
      checkSession();
      if (revokedFriendId !== undefined) {
        const pairKey = accountQueryKey(accountId, 'meetups', 'pair', revokedFriendId);
        const activeKey = accountQueryKey(accountId, 'meetups', 'active');
        await Promise.all([
          queryClient.cancelQueries({ queryKey: pairKey, exact: true }),
          queryClient.cancelQueries({ queryKey: activeKey, exact: true }),
        ]);
        checkSession();
        queryClient.removeQueries({ queryKey: pairKey, exact: true });
        await queryClient.resetQueries({ queryKey: activeKey, exact: true });
        checkSession();
      }
      if (success) setFeedback({ kind: 'success', message: typeof success === 'string' ? { key: success } : success });
      try {
        await refreshUser();
        checkSession();
        if ((key.startsWith('block-') || key.startsWith('unblock-')) && blocksQuery.data) {
          await refreshBlocks();
          checkSession();
        }
        const friendsReady = queryClient.getQueryState(accountQueryKey(accountId, 'friends', 'list'))?.status === 'success';
        const viewersReady = !liveLocationEnabled || user?.is_youth === true || queryClient.getQueryState(accountQueryKey(accountId, 'location', 'viewers'))?.status === 'success';
        if (!friendsReady || !viewersReady) {
          setFeedback({ kind: 'error', message: { key: key === 'refresh' ? 'crewRefreshFailed' : 'crewSavedRefreshFailed' } });
        } else {
          afterRefresh?.();
        }
      } catch {
        setFeedback({ kind: 'error', message: { key: key === 'refresh' ? 'crewRefreshFailed' : 'crewSavedRefreshFailed' } });
      }
    } catch (cause) {
      const message: CrewMessage = cause instanceof Error && cause.message ? { detail: cause.message } : { key: failure };
      if (key === 'request') setRequestError(message);
      else setFeedback({ kind: 'error', message });
    } finally {
      mutationLock.current = false;
      setGrantStartPending(false);
      setPending(null);
    }
  }

  function changeLocationAccess(friendId: number, checked: boolean) {
    if (mutationLock.current || viewersUnavailable || viewersLoading) return;
    const isCurrent = checked && !isBroadcasting && !viewers.some(share => Date.parse(share.expires_at) > Date.now()) ? captureBroadcastStart() : null;
    setGrantStartPending(isCurrent !== null);
    void run(`location-${friendId}`, () => checked ? shareLocationWithFriend(friendId) : revokeLocationShare(friendId), checked ? 'crewAccessGrantedHour' : 'crewAccessRevoked', checked ? 'crewGrantFailed' : 'crewRevokeFailed', undefined, isCurrent ? () => {
      if (!isCurrent()) return;
      const confirmed = queryClient.getQueryData<typeof viewers>(accountQueryKey(accountId, 'location', 'viewers'))?.find(share => share.viewer.id === friendId && Date.parse(share.expires_at) > Date.now());
      if (!confirmed) {
        setFeedback({ kind: 'error', message: { key: 'crewShareStartFailed' } });
        return;
      }
      setBroadcastStart({ friendId, grantId: confirmed.id, expiresAt: confirmed.expires_at, isCurrent });
    } : undefined);
  }

  function addFriend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const handle = username.trim();
    if (!handle || !hasUsername) return;
    setRequestError(null);
    void run('request', async () => {
      await api.sendFriendRequest(handle);
      setUsername('');
      setAdding(false);
    }, { key: 'crewRequestSent', handle }, 'crewRequestFailed');
  }

  function blockButton(account: api.BlockedAccount) {
    const name = account.profile.username ? `@${account.profile.username}` : text.crewThisAccount;
    const key = `block-${account.id}`;
    return <button type="button" data-crew-destructive="true" className="ds-btn ds-btn-secondary" {...actionButtonState(key)} aria-label={text.crewBlockLabel.replace('{name}', () => name)} onClick={() => {
      if (pending || confirmation) return;
      const checkSession = captureSessionGeneration();
      setConfirmation({
        title: text.crewBlock,
        message: text.crewBlockConfirm.replace('{name}', () => name),
        action: () => void run(key, async () => {
          checkSession();
          await api.blockAccount(account.id);
        }, 'crewAccountBlocked', 'crewBlockFailed', account.id),
      });
    }}>{pending === key ? text.crewBlocking : text.crewBlock}</button>;
  }

  function endFriendshipButton(id: number, account: api.BlockedAccount, accepted: boolean) {
    const name = account.profile.username ? `@${account.profile.username}` : text.crewThisAccount;
    const key = `${accepted ? 'remove-friend' : 'cancel-request'}-${id}`;
    const label = accepted ? text.crewRemoveFriendLabel : text.crewCancelRequestLabel;
    return <button
      type="button"
      className="ds-btn ds-btn-secondary"
      {...actionButtonState(key)}
      data-crew-destructive={accepted ? 'true' : undefined}
      aria-label={label.replace('{name}', () => name)}
      onClick={() => {
        if (pending || confirmation) return;
        const checkSession = captureSessionGeneration();
        const action = () => void run(
          key,
          () => {
            checkSession();
            return accepted ? api.removeFriendship(id) : api.cancelFriendRequest(id);
          },
          accepted ? 'crewFriendRemoved' : 'crewRequestCancelled',
          accepted ? 'crewRemoveFriendFailed' : 'crewCancelRequestFailed',
          accepted ? account.id : undefined,
        );
        if (accepted) {
          setConfirmation({ title: text.crewRemoveFriend, message: text.crewRemoveFriendConfirm.replace('{name}', () => name), action });
        } else action();
      }}
    >{accepted
      ? pending === key ? text.crewRemovingFriend : text.crewRemoveFriend
      : pending === key ? text.crewCancellingRequest : text.crewCancelRequest}
    </button>;
  }

  const retry = () => void run('refresh', async () => {}, null, 'crewRefreshFailed');
  const requestCount = (friendsData?.pending_incoming.length ?? 0) + (friendsData?.pending_outgoing.length ?? 0);
  const [friendSearch, setFriendSearch] = useState('');
  const searchTerm = friendSearch.trim().replace(/^@/, '').toLocaleLowerCase(language);
  const visibleFriends = (friendsData?.accepted ?? []).filter(({ friend }) => !searchTerm || (friend.profile.username ?? '').toLocaleLowerCase(language).includes(searchTerm));

  const now = useAccessClock(viewers);
  const currentViewers = viewers.filter(share => {
    const expiry = Date.parse(share.expires_at);
    return !Number.isFinite(expiry) || expiry > now;
  });
  const hasActiveViewer = currentViewers.some(share => Date.parse(share.expires_at) > now);
  const accessUnavailable = viewersUnavailable || viewersLoading;
  const viewerCollator = new Intl.Collator(language, { sensitivity: 'base', numeric: true });
  const sortedViewers = [...currentViewers].sort((a, b) => {
    const nameA = a.viewer.profile.username?.trim() ?? '';
    const nameB = b.viewer.profile.username?.trim() ?? '';
    if (!nameA && nameB) return 1;
    if (nameA && !nameB) return -1;
    return viewerCollator.compare(nameA, nameB) || a.viewer.id - b.viewer.id;
  });

  const connectionLabel = connectionStatus === 'connected' ? text.crewConnectionConnected : connectionStatus === 'connecting' ? text.crewConnectionConnecting : connectionStatus === 'reconnecting' ? text.crewConnectionReconnecting : text.crewConnectionInactive;
  const shortTime = new Intl.DateTimeFormat(language, { timeStyle: 'short' });
  const shortDateTime = new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' });
  const canShareNow = canStartBroadcasting && hasActiveViewer;
  const sharingLabel = text[broadcastStatusMessage[broadcastStatus]];
  const resumeLabel = currentViewers.length > 1 ? text.crewBroadcastResumeAll.replace('{count}', () => currentViewers.length.toLocaleString(language)) : text.crewResumeSharing;

  function accessExpiryLabel(expiresAt: string) {
    const expiry = new Date(expiresAt);
    if (!Number.isFinite(expiry.getTime())) return text.crewAccessExpiryUnknown;
    const sameDay = expiry.toDateString() === new Date(now).toDateString();
    return text.crewAccessUntil.replace('{date}', () => (sameDay ? shortTime : shortDateTime).format(expiry));
  }

  const locationPanel = liveLocationEnabled && <section aria-labelledby="crew-location" className="ds-settings-section ds-crew-section ds-crew-location">
    <div className="ds-settings-heading">
      <h2 id="crew-location" className="ds-crew-privacy-heading"><ShieldCheckIcon aria-hidden="true" />{text.crewLocationAccess}</h2>
    </div>
    <div className="ds-settings-group">
      <div className="ds-settings-block ds-crew-broadcast">
        {liveLocationAvailable ? broadcastAvailable ? <>
          <div className="ds-crew-panel-heading">
            <div role={isBroadcastFailure(broadcastStatus) ? 'alert' : 'status'} className="ds-crew-broadcast-status">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${broadcastStatus === 'active' ? 'bg-success' : 'bg-current text-ink-muted opacity-60'}`} />
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">{sharingLabel}</p>
                {(isBroadcasting || hasActiveViewer) && <p className="ds-meta mt-0.5">{connectionLabel}</p>}
              </div>
            </div>
            <InfoHint message={text.crewStopSharingHelp} descriptionId="crew-stop-sharing-help" />
          </div>
          {(isBroadcasting || hasActiveViewer || broadcastStart !== null || grantStartPending) && <div className="ds-crew-broadcast-controls">
            {isBroadcasting || broadcastStart !== null || grantStartPending ? <button type="button" className="ds-btn ds-btn-ghost ds-crew-pause" aria-describedby="crew-stop-sharing-help" onClick={() => { stopBroadcasting(); setBroadcastStart(null); setGrantStartPending(false); }}>{isBroadcasting && broadcastStatus === 'active' ? text.stopSharing : text.crewBroadcastCancelStart}</button> : <button type="button" className="ds-btn ds-btn-ghost" disabled={!canShareNow || pending !== null || broadcastStart !== null} onClick={() => {
              if (!startBroadcasting(undefined, true)) setFeedback({ kind: 'error', message: { key: 'crewShareStartFailed' } });
            }}>{resumeLabel}</button>}
          </div>}
          {!isBroadcasting && hasActiveViewer && !canShareNow && <p className="ds-meta">{text.liveLocationStartUnavailable}</p>}
        </> : <>
          <p className="text-sm">{text.liveLocationReceiveOnly}</p>
          <p role="status" className="ds-meta">{connectionLabel}</p>
        </> : <p className="ds-meta">{text.crewDeviceLocationUnavailable}</p>}
      </div>
      <div className="ds-settings-block ds-crew-viewers">
        <div className="ds-crew-panel-heading">
          <h3 className="min-w-0 text-xs font-semibold text-ink-muted">{text.crewPeopleWithAccess}{!accessUnavailable && <span className="ms-1.5 tabular-nums">({currentViewers.length.toLocaleString(language)})</span>}</h3>
          <InfoHint message={text.crewAccessHelp} />
        </div>
        {viewersLoading ? <p role="status" className="ds-meta">{text.crewLoading}</p> : viewersUnavailable ? <div className="grid gap-2">
          <p role="alert" className="text-sm text-danger">{text.crewAccessCheckFailed}</p>
          <button type="button" className="ds-btn ds-btn-secondary w-full" {...actionButtonState('refresh')} onClick={retry}>{pending === 'refresh' ? text.crewRefreshing : text.crewRetryAccess}</button>
        </div> : currentViewers.length === 0 ? <p className="ds-meta">{text.crewNoAccess}</p> : <ul className="divide-y divide-border">
          {sortedViewers.map(({ id, viewer, expires_at }) => {
            const username = viewer.profile.username?.trim();
            const handle = username ? `@${username}` : text.crewThisAccount;
            const expiry = new Date(expires_at);
            const validExpiry = Number.isFinite(expiry.getTime());
            const expiryLabel = accessExpiryLabel(expires_at);
            const fullExpiry = validExpiry ? text.crewAccessUntil.replace('{date}', () => expiry.toLocaleString(language)) : expiryLabel;
            const accessKey = `location-${viewer.id}`;
            const labelId = `crew-viewer-access-${id}`;
            const expiryId = `crew-viewer-expiry-${id}`;
            return <li key={id} className="ds-crew-viewer-row">
              <span className="ds-avatar ds-crew-viewer-avatar" aria-hidden="true">{firstGrapheme(username ?? '').toLocaleUpperCase(language) || '?'}</span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink" title={handle}>{handle}</p>
                <span id={labelId} className="sr-only">{text.crewFriendLocationAccessFor.replace('{name}', () => handle)}</span>
                {validExpiry ? <time id={expiryId} dateTime={expires_at} title={fullExpiry} className="block truncate text-xs tabular-nums text-ink-muted">{pending === accessKey ? text.crewAccessChanging : expiryLabel}</time> : <p id={expiryId} className="text-xs text-ink-muted">{expiryLabel}</p>}
              </div>
              {validExpiry ? <ToggleSwitch checked disabled={pending !== null} busy={pending === accessKey} waiting={pending !== null && pending !== accessKey} labelId={labelId} descriptionId={expiryId} onChange={checked => changeLocationAccess(viewer.id, checked)} /> : <button type="button" className="ds-btn ds-btn-ghost ds-crew-revoke" aria-label={text.crewRevokeAccessLabel.replace('{name}', () => handle)} {...actionButtonState(accessKey)} onClick={() => changeLocationAccess(viewer.id, false)}>{pending === accessKey ? text.crewRevokingShort : text.crewRevokeShort}</button>}
            </li>;
          })}
        </ul>}
      </div>
    </div>
  </section>;

  return <section aria-labelledby="crew-title" className="ds-container ds-crew-layout ds-crew-redesign">
    {confirmation && <ConfirmationDialog open title={confirmation.title} message={confirmation.message} confirmLabel={confirmation.title} destructive confirmDisabled={pending !== null} onCancel={() => setConfirmation(null)} onConfirm={() => {
      if (pending) return;
      const action = confirmation.action;
      setConfirmation(null);
      action();
    }} />}
    <header className="ds-page-header mb-6">
      <div className="min-w-0">
        <h1 id="crew-title" tabIndex={-1} className="ds-page-title">{text.navCrew}</h1>
        <p className="ds-page-subtitle mt-1">{text.crewIntroduction}</p>
      </div>
      {!user?.is_youth && !isLoading && (hasUsername ? friendsData && <button type="button" aria-haspopup="dialog" className="ds-btn ds-btn-primary ds-crew-add" onClick={() => { setRequestError(null); setAdding(true); }}><UserPlusIcon className="size-4" aria-hidden="true" />{text.crewAddFriend}</button> : <Link to="/profile?setup=1" className="ds-btn ds-btn-primary ds-crew-add">{text.crewChooseUsername}</Link>)}
    </header>
    {user?.is_youth ? <div className="mt-6 space-y-3 border-t border-border pt-6">
      <p className="text-sm text-ink-muted">{guardianPairingEnabled ? text.crewGuardianAlternative : text.crewYouthUnavailable}</p>
      {guardianPairingEnabled && <Link to="/profile" className="ds-btn ds-btn-primary">{text.crewGuardianSettings}</Link>}
    </div> : isLoading ? <div role="status" className="ds-loading-state">{text.crewLoading}</div> : <>
      {feedback?.kind === 'error' && <p role="alert" className="ds-crew-feedback text-danger">{renderMessage(feedback.message)}</p>}
      {feedback?.kind === 'success' && <ToastNotice kind="success" duration={6000} message={renderMessage(feedback.message)} />}
      <div className="ds-crew-content">
        <div className="ds-crew-directory">
      {friendsLoading ? <section className="ds-settings-section ds-crew-section" aria-labelledby="crew-friends-loading-title" aria-busy="true">
        <div className="ds-settings-heading"><h2 id="crew-friends-loading-title" className="ds-h2">{text.crewFriends}</h2></div>
        <p role="status" className="sr-only">{text.crewLoading}</p>
        <ul className="ds-settings-group ds-crew-friends-group divide-y divide-border" aria-hidden="true" data-loading-placeholder={showFriendsSkeleton ? undefined : 'waiting'}>
          {Array.from({ length: 3 }, (_, index) => <li key={index} className="ds-crew-contact"><div className="ds-crew-contact-identity"><span className="ds-avatar ds-skeleton shrink-0" /><div className="grid min-w-0 flex-1 gap-2"><span className="ds-skeleton h-4 w-3/4" /><span className="ds-skeleton h-3 w-1/2" /></div></div><div className="ds-crew-access-actions">{liveLocationEnabled && <span className="ds-skeleton h-6 w-11" />}<span className="ds-skeleton size-4" /></div></li>)}
        </ul>
      </section> : !friendsData ? <div className={`mt-4 ${row}`}>
        <p role="alert" className="text-sm text-danger">{text.crewFriendsLoadFailed}</p>
        <button type="button" className="ds-btn ds-btn-secondary" {...actionButtonState('refresh')} onClick={retry}>{pending === 'refresh' ? text.crewRefreshing : text.crewRetryFriends}</button>
      </div> : <>
        <section aria-labelledby="crew-friends" className="ds-settings-section ds-crew-section">
          <div className="ds-settings-heading ds-crew-section-heading">
            <h2 id="crew-friends" tabIndex={-1} className="ds-h2">{text.crewFriends}</h2>
            <span className="ds-crew-count">{friendsData.accepted.length.toLocaleString(language)}{hasMoreFriends ? '+' : ''}</span>
          </div>
          <div className="ds-settings-group ds-crew-friends-group">
          {liveLocationEnabled && friendsData.accepted.length > 0 && <p className="ds-crew-share-help ds-meta">{text.crewShareDirectHelp}</p>}
          {(friendsData.accepted.length >= 6 || friendSearch) && <div className="ds-crew-search"><label htmlFor="crew-search" className="sr-only">{text.crewSearchLoaded}</label><SearchField><input id="crew-search" type="search" enterKeyHint="done" autoComplete="off" autoCapitalize="none" spellCheck={false} className="ds-input" value={friendSearch} onChange={event => setFriendSearch(event.target.value)} placeholder={text.crewSearchPlaceholder} /></SearchField>{hasMoreFriends && <p className="ds-meta">{text.crewSearchScope}</p>}</div>}
          {friendsData.accepted.length === 0 ? <div className="ds-empty-state"><p>{hasMoreFriends ? text.crewLoadMoreResults : hasUsername ? text.crewNoFriends : text.crewNeedUsername}</p></div> : visibleFriends.length === 0 ? <div className="ds-empty-state"><p role="status">{text.crewNoMatchingFriends}</p><button type="button" className="ds-btn ds-btn-secondary" onClick={() => { setFriendSearch(''); document.getElementById(friendsData.accepted.length >= 6 ? 'crew-search' : 'crew-friends')?.focus(); }}>{text.crewClearSearch}</button></div> : <ul className="divide-y divide-border">
            {visibleFriends.map(({ id, friend }) => {
              const share = currentViewers.find(entry => entry.viewer.id === friend.id);
              const hasAccess = share !== undefined && Date.parse(share.expires_at) > now;
              const accessKnown = !accessUnavailable && (share === undefined || hasAccess);
              const accessKey = `location-${friend.id}`;
              const renewKey = `renew-${friend.id}`;
              const changingAccess = pending === accessKey || pending === renewKey;
              const labelId = `crew-friend-access-${id}`;
              const statusId = `crew-friend-access-status-${id}`;
              const handle = friend.profile.username ? `@${friend.profile.username}` : text.crewThisAccount;
              return <li key={id} className="ds-crew-contact">
                <div className="ds-crew-contact-identity">
                  <span className="ds-avatar" aria-hidden="true">{firstGrapheme(friend.profile.username?.trim() ?? '').toUpperCase() || '?'}</span>
                  <div className="min-w-0"><p className="text-ink">{friend.profile.username}</p><p className="mt-1 text-xs tabular-nums text-ink-muted">{friend.profile.skate_cred.toLocaleString(language)} cred</p></div>
                </div>
                <div className="ds-crew-access-actions">
                  {liveLocationEnabled && <div className="ds-crew-access-control">
                    <div className="min-w-0">
                      <span className="ds-crew-access-label">{text.crewFriendLocationAccess}</span>
                      <span id={labelId} className="sr-only">{text.crewFriendLocationAccessFor.replace('{name}', () => handle)}</span>
                      <span id={statusId} role="status" className="ds-crew-access-detail">{changingAccess || broadcastStart?.friendId === friend.id ? text.crewAccessChanging : !accessKnown ? text.crewAccessUnavailable : hasAccess && share ? <>{broadcastStatus !== 'active' && <>{sharingLabel}<br /></>}{accessExpiryLabel(share.expires_at)}</> : text.crewAccessOneHour}</span>
                    </div>
                    {accessKnown ? <ToggleSwitch checked={hasAccess} disabled={pending !== null} busy={changingAccess} waiting={pending !== null && !changingAccess} labelId={labelId} descriptionId={statusId} onChange={checked => changeLocationAccess(friend.id, checked)} /> : <span className="ds-crew-switch-unavailable" aria-hidden="true">·</span>}
                  </div>}
                  <Menu>
                    <MenuButton type="button" className="ds-btn ds-btn-icon ds-btn-ghost ds-crew-more" aria-label={text.crewContactActions.replace('{name}', () => friend.profile.username || text.crewThisAccount)}><EllipsisHorizontalIcon aria-hidden="true" /></MenuButton>
                    <MenuItems anchor="bottom end" className="ds-crew-menu">
                      {liveLocationEnabled && accessKnown && hasAccess && <MenuItem disabled={pending !== null}><button type="button" className="ds-btn ds-btn-ghost" {...actionButtonState(renewKey)} onClick={() => void run(renewKey, () => shareLocationWithFriend(friend.id), 'crewAccessRenewedHour', 'crewRenewFailed')}>{text.crewRenewAccess}</button></MenuItem>}
                      <MenuItem disabled={pending !== null}>{endFriendshipButton(id, friend, true)}</MenuItem>
                      <MenuItem disabled={pending !== null}>{blockButton(friend)}</MenuItem>
                      <MenuItem disabled={pending !== null}>{reportButton(friend)}</MenuItem>
                    </MenuItems>
                  </Menu>
                </div>
              </li>;
            })}
          </ul>}
          </div>
        </section>
        {requestCount > 0 && <section aria-labelledby="crew-requests" className="ds-settings-section ds-crew-section">
          <div className="ds-settings-heading ds-crew-section-heading">
            <h2 id="crew-requests" className="ds-h2">{text.crewPendingRequests}</h2>
            <span className="ds-crew-count">{requestCount.toLocaleString(language)}{hasMoreFriends ? '+' : ''}</span>
          </div>
          <div className="ds-settings-group">
          {friendsData.pending_incoming.length > 0 && <div className="ds-settings-block">
            <h3 className="ds-h3">{text.crewNeedsResponse}</h3>
            <ul className="divide-y divide-border">
              {friendsData.pending_incoming.map(({ id, friend }) => <li key={id} className="ds-crew-request">
                <div className="ds-crew-contact-identity"><span className="ds-avatar" aria-hidden="true">{firstGrapheme(friend.profile.username?.trim() ?? '').toUpperCase() || '?'}</span><p className="min-w-0 text-ink">{friend.profile.username}</p></div>
                <div className="ds-crew-request-actions">
                  <button type="button" className="ds-btn ds-btn-primary" {...actionButtonState(`accept-${id}`)} onClick={() => void run(`accept-${id}`, () => api.acceptFriendRequest(id, friend.id), 'crewRequestAccepted', 'crewAcceptFailed')}>{pending === `accept-${id}` ? text.crewAccepting : text.crewAccept}</button>
                  <button type="button" className="ds-btn ds-btn-ghost" {...actionButtonState(`decline-${id}`)} onClick={() => void run(`decline-${id}`, () => api.declineFriendRequest(id), 'crewRequestDeclined', 'crewDeclineFailed')}>{pending === `decline-${id}` ? text.crewDeclining : text.crewDecline}</button>
                  <Menu>
                    <MenuButton type="button" className="ds-btn ds-btn-icon ds-btn-ghost ds-crew-more" aria-label={text.crewContactActions.replace('{name}', () => friend.profile.username || text.crewThisAccount)}><EllipsisHorizontalIcon aria-hidden="true" /></MenuButton>
                    <MenuItems anchor="bottom end" className="ds-crew-menu"><MenuItem disabled={pending !== null}>{blockButton(friend)}</MenuItem><MenuItem disabled={pending !== null}>{reportButton(friend)}</MenuItem></MenuItems>
                  </Menu>
                </div>
              </li>)}
            </ul>
          </div>}
          {friendsData.pending_outgoing.length > 0 && <div className="ds-settings-block">
            <h3 className="ds-h3">{text.crewOutgoingRequests}</h3>
            <ul className="divide-y divide-border">
              {friendsData.pending_outgoing.map(({ id, friend }) => <li key={id} className="ds-crew-request">
                <div className="ds-crew-contact-identity"><span className="ds-avatar" aria-hidden="true">{firstGrapheme(friend.profile.username?.trim() ?? '').toUpperCase() || '?'}</span><div className="min-w-0"><p className="text-ink">{friend.profile.username}</p><p className="ds-meta mt-1">{text.crewAwaitingResponse}</p></div></div>
                <Menu>
                  <MenuButton type="button" className="ds-btn ds-btn-icon ds-btn-ghost ds-crew-more" aria-label={text.crewContactActions.replace('{name}', () => friend.profile.username || text.crewThisAccount)}><EllipsisHorizontalIcon aria-hidden="true" /></MenuButton>
                  <MenuItems anchor="bottom end" className="ds-crew-menu">
                    <MenuItem disabled={pending !== null}>{endFriendshipButton(id, friend, false)}</MenuItem>
                    <MenuItem disabled={pending !== null}>{blockButton(friend)}</MenuItem>
                  </MenuItems>
                </Menu>
              </li>)}
            </ul>
          </div>}
          </div>
        </section>}
      </>}
      <FriendPagesButton waiting={pending !== null} />
        </div>
        <aside className="ds-crew-settings" aria-label={text.shellPrivacy}>
      {locationPanel}
      <section aria-labelledby="crew-blocked" className="ds-settings-section ds-crew-section ds-crew-blocked">
        <div className="ds-settings-heading flex-wrap">
          <h2 id="crew-blocked" className="ds-h2">{text.crewBlockedAccounts}</h2>
          <button type="button" className="ds-btn ds-btn-secondary" {...actionButtonState('load-blocks')} onClick={() => void run('load-blocks', async () => {
            await refreshBlocks();
          }, null, 'crewBlocksLoadFailed')}>{pending === 'load-blocks' ? text.crewLoadingBlocks : blockedAccounts === null ? text.crewShowBlocked : text.crewRefreshBlocked}</button>
        </div>
        {blocksQuery.isFetching && <p role="status" className="ds-meta">{blockedAccounts === null ? text.crewLoadingBlocks : text.refreshingContent}</p>}
        {blocksQuery.isError && <p role="alert" className="ds-meta text-danger">{rateLimitedErrorMessage(blocksQuery.error, text.crewBlocksLoadFailed)}</p>}
        {(blockedAccounts !== null || nextBlockedAfter !== null) && <div className="ds-settings-group"><div className="ds-settings-block">
        {blockedAccounts !== null && (blockedAccounts.length === 0 && nextBlockedAfter === null ? <p className="ds-body-text">{text.crewNoBlockedAccounts}</p> : <ul className="divide-y divide-border">
          {blockedAccounts.map(account => <li key={account.id} className={row}>
            <p className="min-w-0 wrap-break-word text-sm font-medium text-ink">{account.profile.username ? `@${account.profile.username}` : text.crewBlockedAccount}</p>
            <button type="button" className="ds-btn ds-btn-secondary" {...actionButtonState(`unblock-${account.id}`)} onClick={() => void run(`unblock-${account.id}`, async () => {
              await api.unblockAccount(account.id);
            }, 'crewAccountUnblocked', 'crewUnblockFailed')}>{pending === `unblock-${account.id}` ? text.crewUnblocking : text.crewUnblock}</button>
            <Menu>
              <MenuButton type="button" className="ds-btn ds-btn-icon ds-btn-ghost ds-crew-more" aria-label={text.crewContactActions.replace('{name}', () => account.profile.username || text.crewThisAccount)}><EllipsisHorizontalIcon aria-hidden="true" /></MenuButton>
              <MenuItems anchor="bottom end" className="ds-crew-menu"><MenuItem disabled={pending !== null}>{reportButton(account)}</MenuItem></MenuItems>
            </Menu>
          </li>)}
        </ul>)}
        {nextBlockedAfter !== null && <button type="button" className="ds-btn ds-btn-secondary mt-3" {...actionButtonState('more-blocks')} onClick={() => void run('more-blocks', async () => {
          await blocksQuery.fetchNextPage({ cancelRefetch: false, throwOnError: true });
        }, null, 'crewBlocksLoadFailed')}>{pending === 'more-blocks' ? text.crewLoadingBlocks : text.rideLoadMore}</button>}
        </div></div>}
      </section>
        </aside>
      </div>
      {reportTarget && <AccountReportDialog key={reportTarget.id} target={reportTarget} onClose={() => setReportTarget(null)} onReported={() => { setReportTarget(null); setFeedback({ kind: 'success', message: { key: 'crewReportSaved' } }); }} />}
      <Dialog open={adding} onClose={() => { if (pending !== 'request') setAdding(false); }} className="relative z-50">
        <div aria-hidden="true" className="workspace-scrim" />
        <div className="ds-dialog-viewport overflow-y-auto md:p-4">
          <div className="flex min-h-full items-end justify-center md:items-center">
            <DialogPanel className="ds-modal w-full max-w-md rounded-t-xl rounded-b-none md:rounded-xl">
              <DialogTitle className="ds-h2">{text.crewAddFriendTitle}</DialogTitle>
              <p className="ds-body-text mt-2 text-ink-muted">{text.crewInviteDescription}</p>
              <form onSubmit={addFriend} className="ds-form mt-5">
                <div className="ds-field">
                  <label htmlFor="crew-username" className="ds-label">{text.crewUsernameLabel}</label>
                  <input id="crew-username" data-autofocus className="ds-input" inputMode="text" enterKeyHint="go" autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} onChange={event => { setUsername(event.target.value); setRequestError(null); }} required disabled={pending === 'request'} />
                </div>
                {requestError && <p role="alert" className="ds-alert">{renderMessage(requestError)}</p>}
                <div className="ds-form-footer">
                  <button type="button" className="ds-btn ds-btn-secondary" disabled={pending === 'request'} onClick={() => setAdding(false)}>{text.homeCancel}</button>
                  <button type="submit" className="ds-btn ds-btn-primary" {...actionButtonState('request', !username.trim())}>{pending === 'request' ? text.crewSendingRequest : text.crewSendRequest}</button>
                </div>
              </form>
            </DialogPanel>
          </div>
        </div>
      </Dialog>
    </>}
  </section>;
}
