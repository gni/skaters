import { useRef, useState, type FormEvent } from 'react';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog as Dialog } from '@/shared/ui/PlatformDialog';
import { useLocale } from '@/shared/i18n/locale';
import { API_URL, apiFetch, handleResponse, captureSessionGeneration } from '@/shared/api/client';

interface Props {
  onClose: () => void;
  onConfirmed: () => void;
}

export default function PrivateReauthenticateDialog({ onClose, onConfirmed }: Props) {
  const { text } = useLocale();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !password || !/^[0-9]{6}$/.test(code)) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    const checkSession = captureSessionGeneration();
    const body = JSON.stringify({ password, authenticator_code: code });
    setPassword('');
    setCode('');
    try {
      await handleResponse(await apiFetch(`${API_URL}/auth/reauthenticate`, { method: 'POST', body, cache: 'no-store' }));
      checkSession();
      onConfirmed();
    } catch {
      setError(text.reauthFailed);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function close() {
    if (submitting.current) return;
    setPassword('');
    setCode('');
    onClose();
  }

  return <Dialog open onClose={close} className="relative z-50">
    <div aria-hidden="true" className="workspace-scrim" />
    <div className="ds-dialog-viewport overflow-y-auto md:p-4">
      <div className="flex min-h-full items-end justify-center md:items-center">
        <DialogPanel className="ds-modal w-full max-w-md rounded-t-xl rounded-b-none md:rounded-xl">
          <DialogTitle className="ds-h2">{text.reauthTitle}</DialogTitle>
          <p className="ds-body-text mt-2">{text.reauthDescription}</p>
          <form onSubmit={submit} className="ds-form mt-4">
            <div className="ds-field">
              <label htmlFor="reauth-password" className="ds-label">{text.reauthPassword}</label>
              <input id="reauth-password" data-autofocus type="password" enterKeyHint="next" autoComplete="current-password" className="ds-input" value={password} onChange={event => { setPassword(event.target.value); setError(null); }} required minLength={8} maxLength={256} disabled={pending} />
            </div>
            <div className="ds-field">
              <label htmlFor="reauth-code" className="ds-label">{text.adminVerificationCode}</label>
              <input id="reauth-code" className="ds-input tabular-nums" inputMode="numeric" enterKeyHint="go" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={event => { setCode(event.target.value.replace(/[^0-9]/g, '')); setError(null); }} required disabled={pending} />
            </div>
            {error && <p role="alert" className="ds-alert">{error}</p>}
            <div className="ds-form-footer">
              <button type="button" className="ds-btn ds-btn-secondary" disabled={pending} onClick={close}>{text.homeCancel}</button>
              <button type="submit" className="ds-btn ds-btn-primary" disabled={pending || !password || code.length !== 6}>{pending ? text.reauthConfirming : text.reauthConfirm}</button>
            </div>
          </form>
        </DialogPanel>
      </div>
    </div>
  </Dialog>;
}
