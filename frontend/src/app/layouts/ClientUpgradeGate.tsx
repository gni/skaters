import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useLocale } from '@/shared/i18n/locale';
import { useClientUpgradeStatus } from '@/shared/api/useClientUpgradeStatus';
import { isChunkReloadBlocked, subscribeToChunkReloadBlockers } from '@/shared/platform/chunkRecovery';
import { getNativeRecordingCapability } from '@/shared/platform';
import { useAuth } from '@/features/auth';
import { useLocation as useLiveLocation } from '@/features/location';
import Shell from './Shell';
import NativeRecordingRecovery from './NativeRecordingRecovery';

// Keep authentication, legal information, account/data rights and existing
// recording recovery available even when ordinary workspaces are blocked.
const RECOVERY_PATHS = new Set(['/login', '/privacy', '/terms', '/legal', '/profile', '/freeride', '/offline-maps']);

export default function ClientUpgradeGate({ children }: { children: ReactNode }) {
  const { text } = useLocale();
  const status = useClientUpgradeStatus();
  const { pathname } = useLocation();
  const { user, sessionEpoch, sessionCheckFailed, isLoading } = useAuth();
  const blocked = useSyncExternalStore(subscribeToChunkReloadBlockers, isChunkReloadBlocked, () => false);
  const { stopBroadcasting, isBroadcasting } = useLiveLocation();
  useEffect(() => {
    if (status === 'required' && isBroadcasting) stopBroadcasting();
  }, [status, isBroadcasting, stopBroadcasting]);
  const recoveryPath = pathname.replace(/\/$/, '').toLowerCase() || '/';
  const authenticated = Boolean(user) && sessionEpoch !== null && !sessionCheckFailed && !isLoading;
  // Preserve ordinary authentication redirects, session recovery and public
  // link intent until an authenticated workspace can actually be opened.
  if (!authenticated || status !== 'required' || blocked || RECOVERY_PATHS.has(recoveryPath)) return <>{children}</>;
  return <Shell>
    <section className="ds-container space-y-4 py-6" aria-labelledby="client-upgrade-title">
      <h1 id="client-upgrade-title" className="ds-h2">{text.clientUpgradeRequiredTitle}</h1>
      <p className="text-sm text-ink-muted">{text.clientUpgradeRequiredHelp}</p>
      <div className="flex flex-wrap gap-2">
        <Link to="/profile" className="ds-btn ds-btn-secondary">{text.clientUpgradeAccountRecovery}</Link>
  
        <Link to="/privacy" className="ds-btn ds-btn-secondary">{text.shellPrivacyTitle}</Link>
        {getNativeRecordingCapability() && <Link to="/freeride" className="ds-btn ds-btn-secondary">{text.rideNativeReturnToRecording}</Link>}
      </div>
      <NativeRecordingRecovery />
    </section>
  </Shell>;
}
