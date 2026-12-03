import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { CheckIcon, ChevronRightIcon, MapIcon, MapPinIcon, ShieldCheckIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { Link, useBlocker, useNavigate, useSearchParams } from 'react-router-dom';
import { useLocale } from '@/shared/i18n/locale';
import { firstGrapheme } from '@/shared/utils/unicode';
import { PlatformDialog as Dialog } from '@/shared/ui/PlatformDialog';
import { ConfirmationDialog } from '@/shared/ui/ConfirmationDialog';
import { SettingsSection, SettingsRow } from '@/shared/ui/SettingsSection';
import { ToggleSwitch } from '@/shared/ui/ToggleSwitch';
import { InfoHint } from '@/shared/ui/InfoHint';
import AppearanceSettings from '@/shared/ui/AppearanceSettings';
import { FeatureErrorBoundary } from '@/shared/ui/FeatureErrorBoundary';
import { ApiError, captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { readableQueryData } from '@/shared/api/refreshState';
import { RefreshNotice } from '@/shared/ui/RefreshNotice';
import { useDelayedLoading } from '@/shared/ui/useDelayedLoading';
import { useChunkReloadBlocker } from '@/shared/platform/chunkRecovery';
import { accountQueryKey } from '@/shared/api/accountQueries';
import { useCapabilities } from '@/shared/api/CapabilitiesContext';
import type { UserUpdate } from '@/shared/api/contracts';
import { getNativeOfflineMaps, isWideLayout, subscribeToWideLayout } from '@/shared/platform';
import { setWeatherPreference, useWeatherPreference, weatherAvailable } from '@/shared/privacy/weatherPreference';
import { setAirQualityPreference, useAirQualityPreference, airQualityAvailable } from '@/shared/privacy/airQualityPreference';
import { EmailChangeDialog, EmailVerificationPanel, ReauthenticateDialog, useEmailVerificationStatus, useAuth } from '@/features/auth';
import { exportPersonalData } from '../api';
import PersonalExportDialog from '../components/PersonalExportDialog';
import { CountrySelect, formatParkName, getFavoriteParks, getMySubmissions, useLocalSkateState } from '@/features/skateparks';
import { GuardianPanel } from '@/features/guardians';
import { updateUserProfile } from '../index';

const emojiCategories = [
  { name: 'profileSports', emojis: ['⚽', '🏀', '🏈', '⚾', '🎾', '🏐', '🏄', '🚲', '🛴'] },
  { name: 'profileAnimals', emojis: ['🦊', '🐻', '🐼', '🐨', '🐸', '🐢', '🐙', '🦖'] },
  { name: 'profileNature', emojis: ['🌲', '🍁', '🔥', '🌊', '⭐', '🌈', '⚡', '🌋', '🌙'] },
] as const;

function SettingsLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="ds-settings-link"><span className="flex min-w-0 items-center gap-2">{children}</span><ChevronRightIcon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" /></Link>;
}

function PrivacySettings({ owner, showOfflineMaps }: { owner: number; showOfflineMaps: boolean }) {
  const { text } = useLocale();
  const enabled = useWeatherPreference(owner);
  const available = weatherAvailable();
  const airEnabled = useAirQualityPreference(owner);
  const airAvailable = airQualityAvailable();
  const [storageFailed, setStorageFailed] = useState(false);

  return <SettingsSection id="profile-privacy" title={text.profilePrivacyHeading}>
    <SettingsRow label={text.profileWeatherLabel} labelId="profile-weather-label" descriptionId="profile-weather-description" description={<>{text.profileWeatherConsent}{!available && <span className="mt-1 block">{text.profileWeatherUnavailable}</span>}</>}>
      <ToggleSwitch checked={enabled} disabled={!available} labelId="profile-weather-label" descriptionId="profile-weather-description" onChange={checked => setStorageFailed(!setWeatherPreference(owner, checked))} />
    </SettingsRow>
    <SettingsRow label={text.profileAirQualityLabel} labelId="profile-air-quality-label" descriptionId="profile-air-quality-description" description={<>{text.profileAirQualityConsent}{!airAvailable && <span className="mt-1 block">{text.profileWeatherUnavailable}</span>}</>}>
      <ToggleSwitch checked={airEnabled} disabled={!airAvailable} labelId="profile-air-quality-label" descriptionId="profile-air-quality-description" onChange={checked => setStorageFailed(!setAirQualityPreference(owner, checked))} />
    </SettingsRow>
    {storageFailed && <p role="alert" className="ds-settings-block ds-meta text-danger">{text.profileWeatherStorageFailed}</p>}
    {showOfflineMaps && <SettingsLink to="/offline-maps"><MapIcon className="size-4 shrink-0" aria-hidden="true" />{text.offlineMaps}</SettingsLink>}
    <SettingsLink to="/privacy"><ShieldCheckIcon className="size-4 shrink-0" aria-hidden="true" />{text.shellPrivacyTitle}</SettingsLink>
    <SettingsLink to="/terms">{text.legalTerms}</SettingsLink>
    <SettingsLink to="/legal">{text.legalNotices}</SettingsLink>
  </SettingsSection>;
}

function ProfileIdentity({ owner, email, username, fullName, marker, disabled, onEdit }: { owner: number; email: string; username?: string | null; fullName?: string | null; marker?: string | null; disabled: boolean; onEdit: () => void }) {
  const { text } = useLocale();
  const verification = useEmailVerificationStatus(owner);
  const status = verification.isError ? null : verification.data;
  const initial = firstGrapheme((username || fullName || email).trim()).toUpperCase() || '?';
  return <header className="ds-profile-hero flex flex-nowrap items-center justify-between gap-3">
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <span className="ds-avatar" aria-hidden="true">{marker || initial}</span>
      <div className="min-w-0">
        <h1 id="profile-title" className="ds-h2 wrap-break-word">{username ? `@${username}` : text.profileSetUsername}</h1>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-ink-muted">
          <span className="min-w-0 wrap-break-word">{email}</span>
          {status && <span className={status.verified ? 'text-xs text-success' : 'text-xs text-ink-muted'}>{status.verified ? text.profileEmailVerifiedShort : text.profileEmailUnverifiedShort}</span>}
        </div>
      </div>
    </div>
    <button type="button" className="ds-btn ds-btn-secondary shrink-0" aria-label={text.profileEditDetails} aria-haspopup="dialog" disabled={disabled} onClick={onEdit}>{text.profileEditAction}</button>
  </header>;
}

function ProfileSubmissions({ owner }: { owner: number }) {
  const { text } = useLocale();
  const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const authorized = user?.id === owner && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
  const submissions = useInfiniteQuery({
    queryKey: accountQueryKey(owner, 'skateparks', 'submissions'),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => getMySubmissions(pageParam, signal),
    getNextPageParam: page => page.nextBefore ?? undefined,
    enabled: authorized,
    retry: false,
    networkMode: 'always',
    refetchOnMount: 'always',
  });
  const data = readableQueryData(submissions.data, submissions.error, authorized);
  const parks = data?.pages.flatMap(page => page.items) ?? [];
  const uniqueParks = [...new Map(parks.map(park => [park.id, park])).values()];
  const failed = submissions.isError && data === undefined;
  const stale = data !== undefined && submissions.isError;
  const showSkeleton = useDelayedLoading(authorized && submissions.isPending);
  return <SettingsSection id="profile-submissions" title={text.profileSubmissions} description={text.profileSubmissionsHelp}
    action={<button type="button" className="ds-btn ds-btn-ghost" disabled={!authorized || submissions.isFetching} onClick={() => void submissions.refetch()}>{text.profileSubmissionsRefresh}</button>}>
    {authorized && data !== undefined && <div className="ds-settings-block" hidden={!submissions.isRefetching && !stale}><RefreshNotice refreshing={submissions.isRefetching} stale={stale} error={submissions.error} onRetry={() => void submissions.refetch()} /></div>}
    {!authorized ? <p role="status" className="ds-settings-block ds-meta">{text.refreshSessionRequired}</p> : submissions.isPending ? <div aria-busy="true" data-loading-placeholder={showSkeleton ? undefined : 'waiting'}>
      <p role="status" className="sr-only">{text.profileSubmissionsLoading}</p>
      <ul aria-hidden="true" className="divide-y divide-border">
        {Array.from({ length: 3 }, (_, index) => <li key={index} className="flex min-w-0 items-center justify-between gap-3 px-4 py-3"><span className="flex min-w-0 flex-1 items-center gap-2"><span className="ds-skeleton size-4 shrink-0" /><span className="ds-skeleton h-4 w-2/3" /></span><span className="ds-skeleton h-3 w-16 shrink-0" /></li>)}
      </ul>
    </div>
      : failed ? <div className="ds-settings-block space-y-2"><p role="alert" className="ds-meta text-danger">{rateLimitedErrorMessage(submissions.error, text.profileSubmissionsFailed)}</p><button type="button" className="ds-btn ds-btn-secondary" disabled={submissions.isFetching} onClick={() => void submissions.refetch()}>{text.retry}</button></div>
      : uniqueParks.length === 0 ? (!stale && !submissions.hasNextPage && <div className="ds-settings-block ds-empty-state space-y-3"><p className="ds-meta">{text.profileSubmissionsEmpty}</p><Link to="/" className="ds-btn ds-btn-secondary"><MapIcon className="size-4 shrink-0" aria-hidden="true" />{text.logExploreMap}</Link></div>)
      : <ul className="divide-y divide-border">
        {uniqueParks.map(park => <li key={park.id} className="flex min-w-0 items-center justify-between gap-3 px-4 py-3">
          <span className="flex min-w-0 items-center gap-2"><MapPinIcon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" /><span className="min-w-0 wrap-break-word text-sm font-medium">{formatParkName(park.name)}</span></span>
          <span className={`shrink-0 text-xs ${park.status === 'verified' ? 'text-success' : 'text-ink-muted'}`}>{park.status === 'verified' ? text.profileSubmissionApproved : text.profileSubmissionPending}</span>
        </li>)}
      </ul>}
    {data !== undefined && submissions.hasNextPage && <div className="ds-settings-block">
      {submissions.isFetchNextPageError && <p role="alert" className="ds-meta mb-2 text-danger">{rateLimitedErrorMessage(submissions.error, text.profileSubmissionsFailed)}</p>}
      <button type="button" className="ds-btn ds-btn-secondary w-full" disabled={submissions.isFetching} onClick={() => void submissions.fetchNextPage({ cancelRefetch: false })}>{submissions.isFetchingNextPage ? text.profileSubmissionsLoading : submissions.isFetchNextPageError ? text.retry : text.rideLoadMore}</button>
    </div>}
  </SettingsSection>;
}

function ProfileMetrics({ owner, skateCred }: { owner: number; skateCred: number | undefined }) {
  const { text, language } = useLocale();
  const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const authorized = user?.id === owner && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
  const local = useLocalSkateState(owner);
  const favorites = useQuery({
    queryKey: accountQueryKey(owner, 'profile', 'favorite-preview'),
    queryFn: ({ signal }) => getFavoriteParks(undefined, signal),
    enabled: authorized,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const saved = new Set(Object.values(local.state.parks).filter(entry => entry.saved).map(entry => entry.park.id));
  const data = readableQueryData(favorites.data, favorites.error, authorized);
  for (const park of data?.items ?? []) saved.add(park.id);
  const partial = Boolean(data?.nextAfter);
  const format = (count: number) => count.toLocaleString(language);
  const savedCount = !authorized ? text.profileMetricUnavailable : data !== undefined ? `${partial ? '≥' : ''}${format(saved.size)}` : favorites.isPending ? '…' : text.profileMetricUnavailable;
  const metrics = [
    { label: text.profileSkateCred, value: skateCred === undefined ? text.profileMetricUnavailable : format(skateCred) },
    { label: text.profileParksSkated, value: format(local.skatedCount) },
    { label: text.profileSavedParks, value: savedCount },
  ];
  return <div className="min-w-0">
    <div className="relative">
      <dl className="ds-settings-group ds-profile-metrics grid grid-cols-3 divide-x divide-border" aria-busy={authorized && favorites.isFetching}>
        {metrics.map(metric => <div key={metric.label} className="grid min-w-0 grid-rows-[subgrid] row-span-2 px-2 pb-3 pt-[32px] text-center">
          <dt className="text-xs leading-snug text-ink-muted wrap-anywhere">{metric.label}</dt>
          <dd className="text-lg font-semibold tabular-nums wrap-anywhere">{metric.value}</dd>
        </div>)}
      </dl>
      <div className="absolute end-[4px] top-[4px]"><InfoHint message={[text.profileLocalMetrics, partial ? text.profileMetricsPartial : ''].filter(Boolean).join('\n')} /></div>
    </div>
    {authorized && data !== undefined && (favorites.isRefetching || favorites.isError) && <div className="px-4"><RefreshNotice refreshing={favorites.isRefetching} stale={favorites.isError} error={favorites.error} onRetry={() => void favorites.refetch()} /></div>}
    {authorized && favorites.isError && data === undefined && <div className="flex items-center justify-between gap-2 px-4">
      <p role="alert" className="ds-meta text-danger">{rateLimitedErrorMessage(favorites.error, text.homeFavoritesLoadFailed)}</p>
      <button type="button" className="ds-btn ds-btn-ghost shrink-0" disabled={favorites.isFetching} onClick={() => void favorites.refetch()}>{text.homeTryAgain}</button>
    </div>}
  </div>;
}

function ProfileDialog({ open, onClose, title, disabled, children }: { open: boolean; onClose: () => void; title: string; disabled: boolean; children: ReactNode }) {
  const { text } = useLocale();
  return <Dialog open={open} onClose={() => { if (!disabled) onClose(); }} className="relative z-50">
    <div aria-hidden="true" className="workspace-scrim" />
    <div className="ds-dialog-viewport overflow-y-auto md:p-4">
      <div className="flex min-h-full items-end justify-center md:items-center">
        <DialogPanel className="ds-modal w-full max-w-lg space-y-4 rounded-t-xl rounded-b-none md:rounded-xl">
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="ds-h2">{title}</DialogTitle>
            <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" data-autofocus aria-label={text.homeClose} disabled={disabled} onClick={onClose}><XMarkIcon className="size-4" aria-hidden="true" /></button>
          </div>
          {children}
        </DialogPanel>
      </div>
    </div>
  </Dialog>;
}

export default function ProfilePage() {
  const { user, sessionEpoch, sessionCheckFailed } = useAuth();
  if (!user || sessionEpoch === null || sessionCheckFailed) return null;
  return <ProfileWorkspace key={`${user.id}:${sessionEpoch}`} />;
}

function ProfileWorkspace() {
  const { text } = useLocale();
  const capabilities = useCapabilities();
  const guardianPairingEnabled = capabilities?.guardian_pairing === true;
  const { user, refreshUser, signOut, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const authorized = user !== null && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
  const desktop = useSyncExternalStore(subscribeToWideLayout, isWideLayout);
  const showOfflineMaps = !desktop && Boolean(getNativeOfflineMaps());
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [profileEdits, setProfileEdits] = useState<UserUpdate>({});
  const baseline: UserUpdate = {
    username: user?.profile?.username ?? '',
    full_name: user?.profile?.full_name ?? '',
    country_code: user?.profile?.country_code ?? null,
    marker_emoji: user?.profile?.marker_emoji || '📍',
  };
  const formData: UserUpdate = { ...baseline, ...profileEdits };
  const [pending, setPending] = useState<'save' | 'signout' | 'signout-all' | 'password' | 'delete' | 'export' | 'email' | null>(null);
  const mutationLock = useRef(false);
  const [passwordError, setPasswordError] = useState<{ detail: string } | 'resetPasswordsMismatch' | 'profilePasswordFailed' | null>(null);
  const { changePassword, deleteAccount } = useAuth();
  const [error, setError] = useState<{ detail: string } | 'profileSignOutFailed' | null>(null);
  const [saveError, setSaveError] = useState<{ detail: string } | 'profileSaveFailed' | 'profileSavedRefreshFailed' | null>(null);
  const [usernameInvalid, setUsernameInvalid] = useState(false);
  const [notice, setNotice] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [emailChange, setEmailChange] = useState<string | null>(null);
  const [emailChanged, setEmailChanged] = useState(false);
  useEffect(() => {
    if (!authorized || pending !== null || searchParams.getAll('setup').length !== 1 || searchParams.get('setup') !== '1') return;
    setProfileOpen(true);
    const remaining = new URLSearchParams(searchParams);
    remaining.delete('setup');
    setSearchParams(remaining, { replace: true });
  }, [authorized, pending, searchParams, setSearchParams]);
  const [markerOpen, setMarkerOpen] = useState(false);
  const markerButton = useRef<HTMLButtonElement>(null);
  const [signOutConfirmation, setSignOutConfirmation] = useState<{ checkSession: () => void } | null>(null);
  const [deletion, setDeletion] = useState<{ step: 'reauth' | 'confirm'; checkSession: () => void } | null>(null);

  const [exportRequest, setExportRequest] = useState<{ checkSession: () => void } | null>(null);
  const [exportData, setExportData] = useState<(Awaited<ReturnType<typeof exportPersonalData>> & { checkSession: () => void }) | null>(null);

  async function handleExportAccount() {
    if (!exportRequest || mutationLock.current || pending) return;
    mutationLock.current = true;
    setPending('export');
    setExportRequest(null);
    setError(null);
    try {
      exportRequest.checkSession();
      const result = await exportPersonalData();
      exportRequest.checkSession();
      setExportData({ ...result, checkSession: exportRequest.checkSession });
    } catch (cause) {
      setError({ detail: cause instanceof ApiError && cause.status === 413
        ? text.profileExportTooLarge : rateLimitedErrorMessage(cause, text.profileExportFailed) });
    } finally {
      mutationLock.current = false;
      setPending(null);
    }
  }

  async function handleDeleteAccount() {
    if (mutationLock.current || pending || deletion?.step !== 'confirm') return;
    mutationLock.current = true;
    setPending('delete');
    setError(null);
    try {
      deletion.checkSession();
      await deleteAccount();
      navigate('/login', { replace: true });
    } catch (cause) {
      setError({ detail: cause instanceof Error && cause.message ? cause.message : text.profileDeleteFailed });
    } finally {
      setDeletion(null);
      mutationLock.current = false;
      setPending(null);
    }
  }

  function editProfile(update: UserUpdate) {
    setNotice(false);
    setSaveError(null);
    setProfileEdits(previous => {
      const next = { ...previous, ...update };
      for (const key of ['username', 'full_name', 'country_code', 'marker_emoji'] as const) {
        if (next[key] === baseline[key]) delete next[key];
      }
      return next;
    });
  }

  function discardProfileChanges() {
    setProfileEdits({});
    setUsernameInvalid(false);
    setSaveError(null);
    setNotice(false);
  }

  function closeProfile() {
    if (mutationLock.current || pending) return;
    setProfileOpen(false);
    setMarkerOpen(false);
  }

  function closePassword() {
    if (mutationLock.current || pending) return;
    setPasswordOpen(false);
    setPasswordError(null);
  }

  function chooseMarker(emoji: string) {
    editProfile({ marker_emoji: emoji });
    setMarkerOpen(false);
    markerButton.current?.focus();
  }

  async function handlePasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutationLock.current || pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = String(fields.get('current_password') ?? '');
    const newPassword = String(fields.get('new_password') ?? '');
    setPasswordError(null);
    if (newPassword !== fields.get('confirm_password')) {
      setPasswordError('resetPasswordsMismatch');
      return;
    }
    mutationLock.current = true;
    setPending('password');
    try {
      await changePassword(currentPassword, newPassword);
      form.reset();
      navigate('/login', { replace: true });
    } catch (cause) {
      setPasswordError(cause instanceof Error && cause.message ? { detail: cause.message } : 'profilePasswordFailed');
    } finally {
      mutationLock.current = false;
      setPending(null);
    }
  }

  async function handleSignOut(allDevices = false) {
    if (mutationLock.current || pending) return;
    mutationLock.current = true;
    setPending(allDevices ? 'signout-all' : 'signout');
    setError(null);
    setNotice(false);
    try {
      await signOut(allDevices);
      navigate('/login', { replace: true });
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? { detail: cause.message } : 'profileSignOutFailed');
    } finally {
      mutationLock.current = false;
      setPending(null);
    }
  }

  const profile = user?.profile;
  const savedMarker = profile?.marker_emoji || '📍';
  const marker = formData.marker_emoji || '📍';
  const changes: UserUpdate = {};
  if (profile) {
    const username = (formData.username ?? '').trim();
    const fullName = formData.full_name ?? '';
    const countryCode = formData.country_code ?? null;
    if (username !== (profile.username ?? '')) changes.username = username;
    if (fullName !== (profile.full_name ?? '')) changes.full_name = fullName;
    if (countryCode !== (profile.country_code ?? null)) changes.country_code = countryCode;
    if (marker !== savedMarker) changes.marker_emoji = marker;
  }
  const hasChanges = Object.keys(changes).length > 0;
  useChunkReloadBlocker(hasChanges || pending !== null || exportRequest !== null || exportData !== null || deletion !== null);
  const navigation = useBlocker(({ currentLocation, nextLocation }) =>
    Boolean(user) &&
    (hasChanges || pending !== null) &&
    currentLocation.pathname !== nextLocation.pathname &&
    nextLocation.pathname !== '/login',
  );

  useEffect(() => {
    if (navigation.state !== 'blocked') return;
    if (pending !== null) {
      navigation.reset();
      return;
    }
    if (!hasChanges) navigation.proceed();
  }, [navigation, pending, hasChanges, text.profileLeaveUnsaved]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!authorized || sessionEpoch !== getSessionGeneration() || mutationLock.current || pending || !hasChanges) return;
    if (changes.username !== undefined && (typeof changes.username !== 'string' || !/^[A-Za-z0-9_]{3,24}$/.test(changes.username))) {
      setNotice(false);
      setSaveError(null);
      setUsernameInvalid(true);
      const field = event.currentTarget.elements.namedItem('username');
      if (field instanceof HTMLInputElement) field.focus();
      return;
    }
    mutationLock.current = true;
    setPending('save');
    setSaveError(null);
    setUsernameInvalid(false);
    setNotice(false);
    let saved = false;
    const checkSession = captureSessionGeneration();
    try {
      await updateUserProfile(changes);
      checkSession();
      saved = true;
      await refreshUser();
      checkSession();
      setProfileEdits({});
      setNotice(true);
      setProfileOpen(false);
      setMarkerOpen(false);
    } catch (cause) {
      setSaveError(saved ? 'profileSavedRefreshFailed' : cause instanceof Error && cause.message ? { detail: cause.message } : 'profileSaveFailed');
    } finally {
      mutationLock.current = false;
      setPending(null);
    }
  }

  if (!user) return null;

  return <section aria-labelledby="profile-title" className="ds-container ds-profile-layout space-y-6">
    {exportRequest && <ReauthenticateDialog onClose={() => setExportRequest(null)} onConfirmed={() => void handleExportAccount()} />}
    {exportData && <PersonalExportDialog {...exportData} onClose={() => setExportData(null)} />}
    {deletion?.step === 'reauth' && <ReauthenticateDialog onClose={() => setDeletion(null)} onConfirmed={() => {
      deletion.checkSession();
      setDeletion({ ...deletion, step: 'confirm' });
    }} />}
    {deletion?.step === 'confirm' && <ConfirmationDialog open title={text.profileDeleteAccount} message={text.profileDeleteConfirm} confirmLabel={pending === 'delete' ? text.profileDeletingAccount : text.profileDeleteAccount} destructive confirmDisabled={pending !== null} onCancel={() => { if (!mutationLock.current) setDeletion(null); }} onConfirm={() => void handleDeleteAccount()} />}
    {signOutConfirmation && navigation.state !== 'blocked' && <ConfirmationDialog open title={text.profileSignOutAll} message={text.profileSignOutAllConfirm} confirmLabel={text.profileSignOutAll} destructive onCancel={() => setSignOutConfirmation(null)} onConfirm={() => {
      if (pending) return;
      const confirmation = signOutConfirmation;
      setSignOutConfirmation(null);
      try {
        confirmation.checkSession();
        void handleSignOut(true);
      } catch {
        setError('profileSignOutFailed');
      }
    }} />}
    {navigation.state === 'blocked' && hasChanges && pending === null && <ConfirmationDialog open title={text.navProfile} message={text.profileLeaveUnsaved} confirmLabel={text.profileDiscardChanges} destructive onCancel={() => navigation.reset()} onConfirm={() => navigation.proceed()} />}
    <div className="space-y-3">
      <ProfileIdentity owner={user.id} email={user.email} username={profile?.username} fullName={profile?.full_name} marker={profile?.marker_emoji} disabled={!authorized || pending !== null} onEdit={() => setProfileOpen(true)} />
      {!profileOpen && (hasChanges || notice) && <p role="status" className={`ds-meta ${notice && !hasChanges ? 'text-success' : 'text-ink-muted'}`}>{hasChanges ? text.profileUnsaved : text.profileSaved}</p>}
      {!profileOpen && saveError && <p role="alert" className="ds-alert">{typeof saveError === 'string' ? text[saveError] : saveError.detail}</p>}
      <ProfileMetrics owner={user.id} skateCred={profile?.skate_cred} />
    </div>
    <FeatureErrorBoundary resetKey={user.id} label={text.profileSubmissions}>
      <ProfileSubmissions owner={user.id} />
    </FeatureErrorBoundary>
    <FeatureErrorBoundary label={text.appearanceHeading}>
      <AppearanceSettings />
    </FeatureErrorBoundary>
    <PrivacySettings owner={user.id} showOfflineMaps={showOfflineMaps} />
    <SettingsSection id="profile-security" title={text.profileSecurityHeading}>
      <EmailVerificationPanel key={`${user.id}:${user.email}`} email={user.email} disabled={pending !== null} />
      {!user.is_superuser && <SettingsRow label={text.emailChangeTitle} description={text.emailChangeHelp}>
        <button type="button" className="ds-btn ds-btn-secondary" aria-haspopup="dialog" disabled={!authorized || pending !== null} onClick={() => {
          if (mutationLock.current || pending !== null) return;
          mutationLock.current = true;
          setEmailChanged(false);
          setPending('email');
          setEmailChange(user.email);
        }}>{text.profileEditAction}</button>
      </SettingsRow>}
      {emailChanged && <p role="status" className="ds-settings-block ds-meta text-success">{text.emailChangeSaved}</p>}
      {emailChange !== null && <EmailChangeDialog accountId={user.id} currentEmail={emailChange} onClose={() => { setEmailChange(null); mutationLock.current = false; setPending(null); }} onSaved={() => { setEmailChange(null); mutationLock.current = false; setPending(null); setEmailChanged(true); }} />}
      <SettingsRow label={text.profilePasswordLabel} description={text.profileChangePasswordHelp}>
        <button type="button" className="ds-btn ds-btn-secondary" aria-label={text.profileChangePassword} aria-haspopup="dialog" disabled={pending !== null} onClick={() => setPasswordOpen(true)}>{text.profileEditAction}</button>
      </SettingsRow>
      <SettingsRow label={text.profileCurrentSession} description={text.profileCurrentSessionHelp}>
        <button type="button" disabled={pending !== null} onClick={() => void handleSignOut()} className="ds-btn ds-btn-secondary whitespace-nowrap">{pending === 'signout' ? text.profileSigningOut : text.profileSignOut}</button>
      </SettingsRow>
      <SettingsRow label={text.profileAllDevices} description={text.profileSessionsHelp}>
        <button type="button" disabled={pending !== null} aria-haspopup="dialog" onClick={() => setSignOutConfirmation({ checkSession: captureSessionGeneration() })} className="ds-btn ds-btn-ghost text-danger whitespace-nowrap">{pending === 'signout-all' ? text.profileSigningOutAllShort : text.profileSignOutAllShort}</button>
      </SettingsRow>
      <SettingsRow label={text.profileExportAccount} description={text.profileExportHelp}>
        <button type="button" className="ds-btn ds-btn-secondary" aria-haspopup="dialog" disabled={pending !== null || exportRequest !== null || exportData !== null || deletion !== null} onClick={() => { setError(null); setExportRequest({ checkSession: captureSessionGeneration() }); }}>{pending === 'export' ? text.profileExportPreparing : text.profileExportDownload}</button>
      </SettingsRow>
      <SettingsRow label={text.profileDeleteAccount} description={text.profileDeleteHelp}>
        <button type="button" className="ds-btn ds-btn-danger" aria-haspopup="dialog" disabled={pending !== null || deletion !== null || exportRequest !== null || exportData !== null} onClick={() => { setError(null); setDeletion({ step: 'reauth', checkSession: captureSessionGeneration() }); }}>{text.profileDeleteAction}</button>
      </SettingsRow>
      {error && <div className="ds-settings-block"><p role="alert" className="ds-alert">{typeof error === 'string' ? text[error] : error.detail}</p></div>}
    </SettingsSection>
    {guardianPairingEnabled && <GuardianPanel key={user.id} isYouth={user.is_youth} />}
    <ProfileDialog open={profileOpen} onClose={closeProfile} title={text.profileEditDetails} disabled={pending !== null}>
      <form onSubmit={handleSubmit} aria-busy={pending === 'save'} className="ds-form ds-profile-form min-w-0">
        <div className="ds-field">
          <label htmlFor="username" className="ds-label">{text.crewUsernameLabel}</label>
          <input id="username" name="username" aria-invalid={usernameInvalid || undefined} aria-errormessage={usernameInvalid ? 'profile-username-error' : undefined} autoComplete="username" enterKeyHint="next" autoCapitalize="none" spellCheck={false} aria-describedby="profile-username-help" maxLength={24} value={formData.username || ''} onChange={event => { setUsernameInvalid(false); editProfile({ username: event.target.value }); }} disabled={pending !== null} className="ds-input" />
          <p id="profile-username-help" className="ds-meta">{text.firstRunUsernameHelp}</p>
          {usernameInvalid && <p id="profile-username-error" role="alert" className="text-sm text-danger">{text.profileUsernameInvalid}</p>}
        </div>
        <div className="ds-field">
          <label htmlFor="full_name" className="ds-label">{text.profileFullName}</label>
          <input id="full_name" name="full_name" autoComplete="name" enterKeyHint="done" value={formData.full_name || ''} onChange={event => editProfile({ full_name: event.target.value })} disabled={pending !== null} className="ds-input" />
        </div>
        <CountrySelect id="profile-country" label={text.profileMapCountry} value={formData.country_code ?? ''} disabled={pending !== null} onChange={code => editProfile({ country_code: code || null })} />
        <div className="space-y-3 border-t border-border pt-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <span role="img" aria-label={text.profileSelectedMarker.replace('{marker}', () => marker === '📍' ? text.profileDefaultPin : marker)} className="grid size-12 shrink-0 place-items-center rounded-full border border-border bg-surface-subtle text-xl">{marker}</span>
            <div className="min-w-0 flex-1"><p className="ds-settings-label">{text.profileMarker}</p><p className="ds-meta text-ink-muted">{text.profileMarkerHelp}</p></div>
            <button ref={markerButton} type="button" aria-expanded={markerOpen} aria-controls={markerOpen ? 'profile-marker-options' : undefined} disabled={pending !== null} onClick={() => setMarkerOpen(value => !value)} className="ds-btn ds-btn-secondary ms-auto shrink-0"><MapPinIcon className="size-4 shrink-0" aria-hidden="true" />{markerOpen ? text.homeClose : text.profileChangeMarker}</button>
          </div>
          {markerOpen && <div id="profile-marker-options" className="space-y-3">
            <p className="ds-meta text-ink-muted">{text.profileChooseMarkerHelp}</p>
            <button type="button" disabled={pending !== null} onClick={() => chooseMarker('📍')} aria-pressed={marker === '📍'} className="ds-btn ds-btn-secondary"><MapPinIcon className="size-4 shrink-0" aria-hidden="true" />{text.profileDefaultPin}{marker === '📍' && <CheckIcon className="size-4 shrink-0" aria-hidden="true" />}</button>
            {emojiCategories.map(({ name, emojis }) => <fieldset key={name}>
              <legend className="ds-label">{text[name]}</legend>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {emojis.map(emoji => <button key={emoji} type="button" disabled={pending !== null} aria-label={`${text[name]}: ${emoji}`} onClick={() => chooseMarker(emoji)} aria-pressed={marker === emoji} className={`ds-btn ds-btn-icon ${marker === emoji ? 'ds-btn-secondary ring-2 ring-ds-focus' : 'ds-btn-ghost'}`}><span className="text-lg">{emoji}</span></button>)}
              </div>
            </fieldset>)}
          </div>}
        </div>
        <p role="status" className="ds-meta">{pending === 'save' ? '' : hasChanges ? text.profileUnsaved : text.profileNoUnsaved}</p>
        <div className="ds-form-footer">
          {Object.keys(profileEdits).length > 0 && <button type="button" className="ds-btn ds-btn-ghost" disabled={pending !== null} onClick={discardProfileChanges}>{text.profileDiscardChanges}</button>}
          <button type="submit" disabled={!authorized || pending !== null || !hasChanges} className="ds-btn ds-btn-primary"><CheckIcon className="size-4 shrink-0" aria-hidden="true" />{pending === 'save' ? text.rideSaving : text.profileSaveChanges}</button>
        </div>
        {saveError && <p role="alert" className="ds-alert">{typeof saveError === 'string' ? text[saveError] : saveError.detail}</p>}
      </form>
    </ProfileDialog>
    <ProfileDialog open={passwordOpen} onClose={closePassword} title={text.profileChangePassword} disabled={pending !== null}>
      <p className="text-sm text-ink-muted">{text.profileChangePasswordHelp}</p>
      <form onSubmit={handlePasswordChange} aria-busy={pending === 'password'} className="ds-form">
        <div className="ds-field">
          <label htmlFor="profile-current-password" className="ds-label">{text.profileCurrentPassword}</label>
          <input id="profile-current-password" name="current_password" type="password" enterKeyHint="next" autoComplete="current-password" required maxLength={256} disabled={pending !== null} className="ds-input" />
        </div>
        <div className="ds-field">
          <label htmlFor="profile-new-password" className="ds-label">{text.resetNewPassword}</label>
          <input id="profile-new-password" name="new_password" type="password" enterKeyHint="next" autoComplete="new-password" required aria-describedby="profile-password-help" minLength={15} maxLength={256} disabled={pending !== null} className="ds-input" />
          <p id="profile-password-help" className="ds-helper">{text.newPasswordHelp}</p>
        </div>
        <div className="ds-field">
          <label htmlFor="profile-confirm-password" className="ds-label">{text.resetConfirmPassword}</label>
          <input id="profile-confirm-password" name="confirm_password" type="password" enterKeyHint="done" autoComplete="new-password" required minLength={15} maxLength={256} disabled={pending !== null} className="ds-input" />
        </div>
        {passwordError && <p role="alert" className="ds-alert">{typeof passwordError === 'string' ? text[passwordError] : passwordError.detail}</p>}
        <div className="flex justify-end"><button type="submit" disabled={pending !== null} className="ds-btn ds-btn-primary">{pending === 'password' ? text.profileChangingPassword : text.profileChangePasswordSubmit}</button></div>
      </form>
    </ProfileDialog>
  </section>;
}
