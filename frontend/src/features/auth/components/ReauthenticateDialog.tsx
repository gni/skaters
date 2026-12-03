import { useRef, useState, type FormEvent } from 'react';
import { DialogPanel, DialogTitle } from '@headlessui/react';
import { PlatformDialog as Dialog } from '@/shared/ui/PlatformDialog';
import { useLocale } from '@/shared/i18n/locale';
import { captureSessionGeneration } from '@/shared/api/client';
import { reauthenticate } from '../api';

interface Props {
  onClose: () => void;
  onConfirmed: () => void;
}

export default function ReauthenticateDialog({ onClose, onConfirmed }: Props) {
  const { text } = useLocale();
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !password) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    const checkSession = captureSessionGeneration();
    const submittedPassword = password;
    setPassword('');
    try {
      await reauthenticate(submittedPassword);
      checkSession();
      onConfirmed();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : text.reauthFailed);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function close() {
    if (submitting.current) return;
    setPassword('');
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
              <input id="reauth-password" data-autofocus type="password" enterKeyHint="go" autoComplete="current-password" className="ds-input" value={password} onChange={event => { setPassword(event.target.value); setError(null); }} required minLength={8} maxLength={256} disabled={pending} />
            </div>

            {error && <p role="alert" className="ds-alert">{error}</p>}
            <div className="ds-form-footer">
              <button type="button" className="ds-btn ds-btn-secondary" disabled={pending} onClick={close}>{text.homeCancel}</button>
              <button type="submit" className="ds-btn ds-btn-primary" disabled={pending || !password}>{pending ? text.reauthConfirming : text.reauthConfirm}</button>
            </div>
          </form>
        </DialogPanel>
      </div>
    </div>
  </Dialog>;
}
