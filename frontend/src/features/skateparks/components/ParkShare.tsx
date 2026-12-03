import { useRef, useState } from 'react';
import { ShareIcon } from '@heroicons/react/24/outline';
import { useLocale } from '@/shared/i18n/locale';
import { isNativePlatformRuntime } from '@/shared/platform';
import { ToastNotice } from '@/shared/ui/ToastRegion';
import type { Skatepark } from '@/shared/api/contracts';
import { formatParkName } from '../formatParkName';
import { buildParkShareLink } from '../parkLink';

export default function ParkShare({ park }: { park: Skatepark }) {
  const { text } = useLocale();
  const [feedback, setFeedback] = useState<'copied' | 'shared' | 'manual' | null>(null);
  const [busy, setBusy] = useState(false);
  const sharing = useRef(false);
  const native = isNativePlatformRuntime();
  const origin = native ? import.meta.env.VITE_PUBLIC_APP_ORIGIN : window.location.origin;
  const link = typeof origin === 'string' ? buildParkShareLink(park.id, origin) : null;
  // Native webview origins are not public URLs. Never guess a deployment host.
  const available = park.status === 'verified' && link !== null && (!native || link.startsWith('https://'));

  async function sharePark() {
    if (!available || !link || sharing.current) return;
    sharing.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: formatParkName(park.name), url: link });
          setFeedback('shared');
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return;
        }
      }
      try {
        await navigator.clipboard.writeText(link);
        setFeedback('copied');
      } catch {
        setFeedback('manual');
      }
    } finally {
      sharing.current = false;
      setBusy(false);
    }
  }

  if (park.status !== 'verified') return null;
  return <div className="space-y-2">
    <button type="button" className="ds-btn ds-btn-secondary w-full" disabled={!available || busy} onClick={() => void sharePark()}>
      <ShareIcon className="size-4 shrink-0" aria-hidden="true" />{text.parkLinkShare}
    </button>
    {!available && <p className="ds-meta">{text.parkLinkShareUnavailable}</p>}
    <div role="status" className={feedback === 'manual' ? 'ds-meta' : 'sr-only'}>{feedback === 'copied' ? text.parkLinkCopied : feedback === 'shared' ? text.parkLinkShared : feedback === 'manual' ? text.parkLinkCopyManual : ''}</div>
    {feedback === 'manual' && link && <input className="ds-input w-full" aria-label={text.parkLinkShare} readOnly value={link} onFocus={event => event.currentTarget.select()} />}
    {(feedback === 'copied' || feedback === 'shared') && <ToastNotice kind="success" duration={5000} announce={false} message={feedback === 'copied' ? text.parkLinkCopied : text.parkLinkShared} />}
  </div>;
}
