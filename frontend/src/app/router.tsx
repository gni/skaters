import { useLocale } from '@/shared/i18n/locale';
import { lazy, Suspense } from 'react';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { getNativeOfflineMaps, isNativePlatformRuntime, useConnectivityHint } from '@/shared/platform';
import { useAuth } from '@/features/auth';
import { OfflinePublicParks, parseParkLink } from '@/features/skateparks';
import Shell from '@/app/layouts/Shell';
import NativeRecordingRecovery from '@/app/layouts/NativeRecordingRecovery';
import FirstRunSetupNotice from '@/app/layouts/FirstRunSetupNotice';

import { recoverableImport } from '@/shared/platform/chunkRecovery';
import { publicLinkSearch } from '@/shared/platform/native/deepLinks';
import { useClientUpgradeStatus } from '@/shared/api/useClientUpgradeStatus';

const LoginPage = lazy(() => recoverableImport(() => import('@/pages/LoginPage')));
const CrewPage = lazy(() => recoverableImport(() => import('@/pages/CrewPage')));
const FreeRidePage = lazy(() => recoverableImport(() => import('@/pages/FreeRidePage')));
const HomePage = lazy(() => recoverableImport(() => import('@/pages/HomePage')));
const LogbookPage = lazy(() => recoverableImport(() => import('@/pages/LogbookPage')));
const ProfilePage = lazy(() => recoverableImport(() => import('@/pages/ProfilePage')));
const PrivacyPage = lazy(() => recoverableImport(() => import('@/pages/PrivacyPage')));
const LegalPage = lazy(() => recoverableImport(() => import('@/pages/LegalPage')));
const OfflineMapsPage = lazy(() => recoverableImport(() => import('@/pages/OfflineMapsPage')));

function RouteLoading() {
  const { text } = useLocale();
  return <div role="status" className="ds-loading-state">{text.loadingPage}</div>;
}

function PrivacyRoute({ kind = 'privacy' }: { kind?: 'privacy' | 'terms' | 'notices' }) {
  const { user, sessionEpoch, sessionCheckFailed, isLoading } = useAuth();
  return <Shell authenticated={Boolean(user) && sessionEpoch !== null && !sessionCheckFailed && !isLoading}>
    <Suspense fallback={<RouteLoading />}>
      {kind === 'privacy' ? <PrivacyPage /> : <LegalPage kind={kind} />}
    </Suspense>
  </Shell>;
}

function OfflineMapsRoute() {
  const { user, sessionEpoch, sessionCheckFailed, isLoading } = useAuth();
  if (!getNativeOfflineMaps()) return <Navigate to="/" replace />;
  return <Shell authenticated={Boolean(user) && sessionEpoch !== null && !sessionCheckFailed && !isLoading}>
    <Suspense fallback={<RouteLoading />}>
      <OfflineMapsPage />
    </Suspense>
  </Shell>;
}

function OfflineMapsAccess() {
  const { text } = useLocale();
  return getNativeOfflineMaps() ? <Link to="/offline-maps" className="ds-btn ds-btn-secondary">{text.offlineMaps}</Link> : null;
}

function LoadingScreen() {
  const { text } = useLocale();
  return (
    <Shell><section className="ds-container space-y-3 py-6">
      <div role="status" className="ds-loading-state">{text.checkingSession}</div>
      <OfflineMapsAccess />
    </section></Shell>
  );
}

function SessionCheckError({ retry }: { retry: () => void }) {
  const { text } = useLocale();
  const connectivity = useConnectivityHint();
  return <Shell><section className="ds-container ds-session-error">
    <div className="ds-error-panel mx-auto w-full max-w-md space-y-4 rounded-xl border border-border bg-surface-overlay p-6">
      <ExclamationTriangleIcon className="size-6 text-danger" aria-hidden="true" />
      <p role="alert" className="text-sm text-danger">{connectivity === 'offline' ? text.sessionOfflineCheckFailed : text.sessionCheckFailed}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ds-btn ds-btn-primary" onClick={retry}>{text.retry}</button>
        <OfflineMapsAccess />
      </div>
      <NativeRecordingRecovery />
      {connectivity === 'offline' && !isNativePlatformRuntime() && <OfflinePublicParks />}
    </div>
  </section></Shell>;
}

function ProtectedLayout() {
  const { text } = useLocale();
  const location = useLocation();
  const parkId = location.pathname === '/' ? parseParkLink(location.search) : null;
  const publicSearch = location.pathname === '/' ? publicLinkSearch(location.search) || (parkId === null ? '' : `?park=${parkId}`) : '';
  const { user, sessionEpoch, isLoading, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed, retrySessionCheck } = useAuth();
  if (isLoading) return <LoadingScreen />;
  if (sessionCheckFailed) return <SessionCheckError retry={retrySessionCheck} />;
  if (!user) return <Navigate to={`/login${publicSearch}`} replace />;
  if (sessionEpoch === null) return <LoadingScreen />;
  return (
    <Shell authenticated notice={<FirstRunSetupNotice key={`${user.id}:${sessionEpoch}`} owner={user.id} />}>
      {sessionRecoveryFailed && <div className="ds-container ds-alert flex flex-wrap items-center justify-between gap-2">
        <p role="alert" className="text-sm">{text.sessionRecoveryFailed}</p>
        <button type="button" className="ds-btn ds-btn-secondary" disabled={sessionRecovering} onClick={retrySessionCheck}>{text.retry}</button>
      </div>}
      <Suspense fallback={<RouteLoading />}>
        <Outlet key={`${user.id}:${sessionEpoch}`} />
      </Suspense>
    </Shell>
  );
}

function LoginRoute() {
  const { text } = useLocale();
  const upgradeRequired = useClientUpgradeStatus() === 'required';
  const connectivity = useConnectivityHint();
  const location = useLocation();
  const parkId = parseParkLink(location.search);
  const publicSearch = publicLinkSearch(location.search) || (parkId === null ? '' : `?park=${parkId}`);
  const { user, sessionEpoch, isLoading, sessionCheckFailed, retrySessionCheck } = useAuth();
  if (isLoading) return <LoadingScreen />;
  if (sessionCheckFailed) return <SessionCheckError retry={retrySessionCheck} />;
  if (user && sessionEpoch === null) return <LoadingScreen />;
  return user ? <Navigate to={upgradeRequired ? '/profile' : `/${publicSearch}`} replace /> : <Shell>
    <Suspense fallback={<RouteLoading />}>
      <LoginPage />
    </Suspense>
    <footer className="ds-container flex flex-wrap justify-center gap-x-4 gap-y-2 pb-4 text-xs text-ink-muted">
      <Link to="/privacy" className="underline underline-offset-2">{text.shellPrivacyTitle}</Link>
      <Link to="/terms" className="underline underline-offset-2">{text.legalTerms}</Link>
      <Link to="/legal" className="underline underline-offset-2">{text.legalNotices}</Link>
    </footer>
    {getNativeOfflineMaps() && <div className="ds-container pb-6"><OfflineMapsAccess /></div>}
    {connectivity === 'offline' && !isNativePlatformRuntime() && <div className="ds-container pb-6"><OfflinePublicParks /></div>}
  </Shell>;
}

export function AppRouter() {
  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route path="/privacy" element={<PrivacyRoute />} />
      <Route path="/terms" element={<PrivacyRoute kind="terms" />} />
      <Route path="/legal" element={<PrivacyRoute kind="notices" />} />
      <Route path="/offline-maps" element={<OfflineMapsRoute />} />
      <Route element={<ProtectedLayout />}>
        <Route index element={<HomePage />} />
        <Route path="freeride" element={<FreeRidePage />} />
        <Route path="logbook" element={<LogbookPage />} />
        <Route path="crew" element={<CrewPage />} />
        <Route path="profile" element={<ProfilePage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
