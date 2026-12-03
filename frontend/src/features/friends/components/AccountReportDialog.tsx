import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog } from '@/shared/ui/PlatformDialog';
import { useLocale } from '@/shared/i18n/locale';
import { useAuth } from '@/features/auth';
import { ApiError, captureSessionGeneration, getSessionGeneration, rateLimitedErrorMessage } from '@/shared/api/client';
import { useConnectivityHint } from '@/shared/platform';
import { useChunkReloadBlocker } from '@/shared/platform/chunkRecovery';
import { reportAccount, type AccountAbuseReportCreate } from '../api';

type Props = { target: { id: number; username: string | null }; onClose: () => void; onReported: () => void };

export default function AccountReportDialog({ target, onClose, onReported }: Props) {
  const { text } = useLocale();
  const { user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed } = useAuth();
  const authorized = !!user && !user.is_youth && !user.is_superuser && user.id !== target.id && sessionEpoch !== null && sessionEpoch === getSessionGeneration() && !sessionCheckFailed && !sessionRecovering && !sessionRecoveryFailed;
  const connectivity = useConnectivityHint();
  const [category, setCategory] = useState<AccountAbuseReportCreate['category']>('abusive_username');
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useChunkReloadBlocker(authorized);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!authorized || locked.current || connectivity === 'offline') return;
    locked.current = true;
    setPending(true);
    setError('');
    const checkSession = captureSessionGeneration();
    try {
      await reportAccount(target.id, { category, note: note.trim() || null });
      checkSession();
      if (mounted.current) onReported();
    } catch (cause) {
      try { checkSession(); } catch { return; }
      if (mounted.current) setError(cause instanceof ApiError && cause.status === 409 ? text.crewReportConflict : rateLimitedErrorMessage(cause, text.crewReportFailed));
    } finally {
      locked.current = false;
      if (mounted.current) setPending(false);
    }
  }
  if (!authorized) return null;
  return <PlatformDialog open onClose={() => { if (!locked.current) onClose(); }} className="relative z-50">
    <div className="workspace-scrim" aria-hidden="true" />
    <div className="ds-dialog-viewport overflow-y-auto md:p-4"><div className="flex min-h-full items-end justify-center md:items-center"><DialogPanel className="ds-modal w-full max-w-md space-y-4 rounded-t-xl rounded-b-none md:rounded-xl" aria-busy={pending}>
      <DialogTitle className="ds-h2 wrap-break-word">{text.crewReportAccount}: {target.username || text.crewThisAccount}</DialogTitle>
      <p className="ds-meta">{text.crewReportHelp}</p>
      <form className="ds-form" onSubmit={submit}>
        <div className="ds-field"><label className="ds-label" htmlFor="report-category">{text.crewReportReason}</label><select id="report-category" className="ds-input" value={category} disabled={pending} onChange={event => { if (event.target.value === 'abusive_username' || event.target.value === 'friend_request_spam') setCategory(event.target.value); setError(''); }}><option value="abusive_username">{text.crewReportUsername}</option><option value="friend_request_spam">{text.crewReportSpam}</option></select></div>
        <div className="ds-field"><label className="ds-label" htmlFor="report-note">{text.crewReportNote}</label><textarea id="report-note" className="ds-input min-h-20" rows={3} maxLength={500} value={note} disabled={pending} onChange={event => setNote(event.target.value)} /></div>
        {connectivity === 'offline' && <p role="status" className="ds-meta">{text.crewReportOffline}</p>}
        {error && <p role="alert" className="ds-alert">{error}</p>}
        <div className="ds-form-footer"><button type="button" className="ds-btn ds-btn-secondary" disabled={pending} onClick={onClose}>{text.homeCancel}</button><button type="submit" className="ds-btn ds-btn-primary" disabled={pending || connectivity === 'offline'}>{pending ? text.crewReportSending : text.crewReportSend}</button></div>
      </form>
    </DialogPanel></div></div>
  </PlatformDialog>;
}
