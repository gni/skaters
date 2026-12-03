import { useRef, useState } from 'react';
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline';
import type { FreeRide } from '@/shared/api/contracts';
import { captureSessionGeneration, getSessionGeneration } from '@/shared/api/client';
import { useLocale } from '@/shared/i18n/locale';
import { isNativePlatformRuntime } from '@/shared/platform';
import { createRideGpx } from '../gpxExport';

export function RideGpxExport({ ride, accountId, sessionEpoch, disabled }: { ride: FreeRide; accountId: number; sessionEpoch: number | null; disabled: boolean }) {
    const { text } = useLocale();
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState<'started' | 'failed' | null>(null);
    const [manual, setManual] = useState<string | null>(null);
    const pending = useRef(false);
    const field = useRef<HTMLTextAreaElement>(null);
    const checkManualSession = useRef<(() => void) | null>(null);

    async function exportRide() {
        if (disabled || pending.current || sessionEpoch === null || sessionEpoch !== getSessionGeneration()) return;
        pending.current = true;
        setBusy(true);
        setManual(null);
        setFeedback(null);
        const checkSession = captureSessionGeneration();
        try {
            checkSession();
            const { content, filename } = createRideGpx(ride, accountId);
            const file = new File([content], filename, { type: 'application/gpx+xml' });
            if (isNativePlatformRuntime()) {
                try {
                    if (!navigator.share || !navigator.canShare?.({ files: [file] })) throw new Error('File sharing unavailable');
                    checkSession();
                    await navigator.share({ files: [file] });
                } catch (error) {
                    if (error instanceof DOMException && error.name === 'AbortError') return;
                    checkSession();
                    checkManualSession.current = checkSession;
                    setManual(content);
                    return;
                }
            } else {
                checkSession();
                const url = URL.createObjectURL(file);
                const anchor = document.createElement('a');
                try {
                    anchor.href = url;
                    anchor.download = filename;
                    document.body.appendChild(anchor);
                    anchor.click();
                } finally {
                    anchor.remove();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                }
            }
            checkSession();
            setFeedback('started');
        } catch {
            setManual(null);
            setFeedback('failed');
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }

    return <div className="space-y-2">
        <button type="button" className="ds-btn ds-btn-secondary" disabled={disabled || busy} onClick={() => void exportRide()}><ArrowDownTrayIcon className="size-4 shrink-0" aria-hidden="true" />{text.rideExportGpx}</button>
        <p className="ds-meta">{text.rideExportPrivate}</p>
        {feedback && <p role="status" className={feedback === 'failed' ? 'ds-alert' : 'ds-meta'}>{feedback === 'failed' ? text.rideExportFailed : text.rideExportStarted}</p>}
        {!disabled && manual !== null && <div className="ds-field">
            <label htmlFor="ride-gpx-content" className="ds-label">{text.rideExportManual}</label>
            <textarea id="ride-gpx-content" ref={field} value={manual} readOnly spellCheck={false} autoComplete="off" className="ds-input min-h-32 font-mono text-xs" />
            <button type="button" className="ds-btn ds-btn-secondary" onClick={() => {
                try { checkManualSession.current?.(); field.current?.select(); }
                catch { setManual(null); }
            }}>{text.profileExportSelect}</button>
        </div>}
    </div>;
}
