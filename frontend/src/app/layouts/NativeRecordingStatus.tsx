import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { captureSessionGeneration, getSessionGeneration, withNativeRecordingSession } from '@/shared/api/client';
import { getNativeRecordingCapability, platformLifecycle } from '@/shared/platform';
import type { NativeRecordingBridge } from '@/shared/platform/native/recording';
import { useLocale } from '@/shared/i18n/locale';

type RecordingStatus = 'checking' | 'idle' | 'recording' | 'unknown';

export default function NativeRecordingStatus({ sessionEpoch }: { sessionEpoch: number }) {
  const capability = getNativeRecordingCapability();
  if (!capability) return null;
  return <RecordingIndicator bridge={capability.bridge} sessionEpoch={sessionEpoch} />;
}

function RecordingIndicator({ bridge, sessionEpoch }: { bridge: NativeRecordingBridge; sessionEpoch: number }) {
  const { text } = useLocale();
  const [status, setStatus] = useState<RecordingStatus>('checking');

  useEffect(() => {
    const checkSession = captureSessionGeneration();
    const controller = new AbortController();
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const current = () => !controller.signal.aborted && getSessionGeneration() === sessionEpoch;

    async function refresh() {
      clearTimer();
      if (!current() || reading || platformLifecycle.isHidden()) return;
      reading = true;
      let next: RecordingStatus = 'unknown';
      try {
        checkSession();
        const active = await withNativeRecordingSession(binding => bridge.isRecording(binding), 'local', controller.signal);
        checkSession();
        next = active ? 'recording' : 'idle';
      } catch {
        // A failed read does not establish that recording has stopped.
      } finally {
        reading = false;
        if (current()) {
          setStatus(next);
          if (!platformLifecycle.isHidden()) {
            timer = setTimeout(() => { void refresh(); }, next === 'idle' ? 30000 : 10000);
          }
        }
      }
    }

    const releaseVisibility = platformLifecycle.onVisibilityChange(() => {
      if (platformLifecycle.isHidden()) clearTimer();
      else void refresh();
    });
    setStatus('checking');
    void refresh();
    return () => {
      controller.abort();
      clearTimer();
      releaseVisibility();
    };
  }, [bridge, sessionEpoch]);

  if (sessionEpoch !== getSessionGeneration() || status === 'idle' || status === 'checking') return null;
  return <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2">
    <div role="status" className="flex min-w-0 items-center gap-2 text-sm font-medium">
      {status === 'recording' && <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-danger" />}
      <span>{status === 'recording' ? text.rideNativeRecordingElsewhere : text.rideNativeStatusUnknown}</span>
    </div>
    <Link to="/freeride" className="ds-btn ds-btn-secondary">{text.rideNativeReturnToRecording}</Link>
  </div>;
}
