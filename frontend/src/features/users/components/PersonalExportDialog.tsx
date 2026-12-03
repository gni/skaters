import { useRef, useState } from 'react';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { useLocale } from '@/shared/i18n/locale';
import { isNativePlatformRuntime } from '@/shared/platform';

interface Props {
  content: string;
  filename: string;
  checkSession: () => void;
  onClose: () => void;
}

export default function PersonalExportDialog({ content, filename, checkSession, onClose }: Props) {
  const { text } = useLocale();
  const [manual, setManual] = useState(false);
  const [feedback, setFeedback] = useState<'started' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const manualField = useRef<HTMLTextAreaElement>(null);

  function revealManual() {
    try { checkSession(); } catch { onClose(); return; }
    setManual(true);
  }
  const native = isNativePlatformRuntime();

  async function save() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      try { checkSession(); } catch { onClose(); return; }
      const file = new File([content], filename, { type: 'application/json' });
      if (native) {
        if (!navigator.share || !navigator.canShare?.({ files: [file] })) {
          revealManual();
          return;
        }
        await navigator.share({ files: [file] });
      } else {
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
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setFeedback('failed');
      revealManual();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <PlatformDialog open onClose={() => { if (!sending.current) onClose(); }} className="relative z-50">
    <div aria-hidden="true" className="workspace-scrim" />
    <div className="ds-dialog-viewport overflow-y-auto md:p-4">
      <div className="flex min-h-full items-end justify-center md:items-center">
        <DialogPanel className="ds-modal w-full max-w-lg rounded-t-xl rounded-b-none md:rounded-xl space-y-4">
          <DialogTitle className="ds-h2">{text.profileExportReady}</DialogTitle>
          <p className="ds-body-text">{text.profileExportPrivate}</p>
          <p className="ds-meta break-all">{filename}</p>
          {manual && <div className="ds-field">
            <label htmlFor="personal-export-json" className="ds-label">{text.profileExportManual}</label>
            <textarea ref={manualField} id="personal-export-json" className="ds-input min-h-32 font-mono text-xs" readOnly value={content} spellCheck={false} autoComplete="off" />
            <button type="button" className="ds-btn ds-btn-secondary" onClick={() => { try { checkSession(); manualField.current?.select(); } catch { onClose(); } }}>{text.profileExportSelect}</button>
          </div>}
          {feedback && <p role="status" className={feedback === 'failed' ? 'ds-alert' : 'ds-meta'}>{feedback === 'failed' ? text.profileExportSaveFailed : text.profileExportStarted}</p>}
          <div className="ds-form-footer flex-wrap">
            <button type="button" className="ds-btn ds-btn-secondary" disabled={busy} onClick={onClose}>{text.homeClose}</button>
            {!manual && <button type="button" className="ds-btn ds-btn-secondary" disabled={busy} onClick={revealManual}>{text.profileExportManualAction}</button>}
            <button type="button" className="ds-btn ds-btn-primary" disabled={busy} onClick={() => void save()}>{native ? text.profileExportShare : text.profileExportDownload}</button>
          </div>
        </DialogPanel>
      </div>
    </div>
  </PlatformDialog>;
}
