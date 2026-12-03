import { useRef, useState } from 'react';
import { captureSessionGeneration, withNativeRecordingSession } from '@/shared/api/client';
import { getNativeRecordingCapability } from '@/shared/platform';
import { useLocale } from '@/shared/i18n/locale';
import type { NativeRecordingBridge } from '@/shared/platform/native/recording';

export default function NativeRecordingRecovery() {
  const capability = getNativeRecordingCapability();
  return capability ? <StopRecordingControl bridge={capability.bridge} /> : null;
}

function StopRecordingControl({ bridge }: { bridge: NativeRecordingBridge }) {
  const { text } = useLocale();
  const [checkSession] = useState(() => captureSessionGeneration());
  const [status, setStatus] = useState<'idle' | 'stopping' | 'completed' | 'failed'>('idle');
  const pending = useRef(false);

  async function stop() {
    if (pending.current) return;
    pending.current = true;
    setStatus('stopping');
    try {
      checkSession();
      await withNativeRecordingSession(binding => bridge.stopActive(binding), 'local');
      checkSession();
      setStatus('completed');
    } catch {
      setStatus('failed');
    } finally {
      pending.current = false;
    }
  }

  return <section className="mt-4 space-y-3 py-3">
    <h2 className="ds-h2">{text.rideNativeRecoveryTitle}</h2>
    <p className="text-sm text-ink-muted">{text.rideNativeRecoveryHelp}</p>
    <button type="button" className="ds-btn ds-btn-danger" disabled={status === 'stopping'} onClick={() => void stop()}>
      {status === 'stopping' ? text.rideNativeStopping : text.rideNativeStopActive}
    </button>
    {status === 'completed' && <p role="status" className="text-sm">{text.rideNativeRecoveryCompleted}</p>}
    {status === 'failed' && <p role="alert" className="text-sm text-danger">{text.rideNativeRecoveryFailed}</p>}
  </section>;
}
