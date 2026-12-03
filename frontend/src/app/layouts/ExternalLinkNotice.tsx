import { useSyncExternalStore } from 'react';
import { useLocale } from '@/shared/i18n/locale';
import { dismissExternalLinkError, getExternalLinkError, subscribeToExternalLinkError } from '@/shared/platform/native/externalLinks';
import { ToastNotice } from '@/shared/ui/ToastRegion';
import { dismissPublicLinkNavigationDeferred, getPublicLinkNavigationDeferred, subscribeToPublicLinkNavigation } from '@/shared/platform/native/deepLinks';
import { dismissAccountDeletionNotice, getAccountDeletionNotice, subscribeAccountDeletionNotice } from '@/shared/privacy/accountDeletion';
import { dismissDeferredUpdate, getDeferredUpdate, subscribeToDeferredUpdate } from '@/shared/platform/chunkRecovery';
import { dismissPublicShellUpdate, getPublicShellUpdateWaiting, subscribeToPublicShellUpdate } from '@/shared/platform/browser/publicShell';

export default function ExternalLinkNotice() {
  const { text } = useLocale();
  const navigationDeferred = useSyncExternalStore(subscribeToPublicLinkNavigation, getPublicLinkNavigationDeferred, () => false);
  const failed = useSyncExternalStore(subscribeToExternalLinkError, getExternalLinkError, () => false);
  const deferred = useSyncExternalStore(subscribeToDeferredUpdate, getDeferredUpdate, () => false);
  const shellUpdate = useSyncExternalStore(subscribeToPublicShellUpdate, getPublicShellUpdateWaiting, () => false);
  const deletion = useSyncExternalStore(subscribeAccountDeletionNotice, getAccountDeletionNotice, () => null);
  return <>
    {deletion && <ToastNotice kind={deletion === 'deleted' ? 'success' : 'error'} duration={deletion === 'deleted' ? 6000 : 0} message={deletion === 'deleted' ? text.accountDeleted : text.accountDeletionCleanupFailed} onDismiss={dismissAccountDeletionNotice} />}
    {failed && <ToastNotice kind="error" message={text.externalLinkFailed} onDismiss={dismissExternalLinkError} />}
    {navigationDeferred && <ToastNotice kind="info" duration={0} message={text.publicLinkNavigationDeferred} onDismiss={dismissPublicLinkNavigationDeferred} />}
    {deferred && <ToastNotice kind="info" message={text.updateDeferred} onDismiss={dismissDeferredUpdate} />}
    {shellUpdate && !deferred && <ToastNotice kind="info" duration={0} message={text.publicShellUpdateWaiting} onDismiss={dismissPublicShellUpdate} />}
  </>;
}
