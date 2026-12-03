import { useLocale } from '@/shared/i18n/locale';
import { ArrowLeftIcon } from '@heroicons/react/24/outline';
import { useRef, useState, type FormEvent } from 'react';
import { confirmPasswordReset, requestPasswordReset } from '../api';

interface Props {
  initialEmail: string;
  onBack: () => void;
  onReset: () => void;
}

export default function PasswordResetPanel({ initialEmail, onBack, onReset }: Props) {
  const { text } = useLocale();
  const [email, setEmail] = useState(initialEmail);
  const [pending, setPending] = useState<'request' | 'confirm' | null>(null);
  const mutationLock = useRef(false);
  const [error, setError] = useState<{ message: string } | { key: keyof typeof text } | null>(null);
  const [notice, setNotice] = useState(false);

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutationLock.current || pending) return;
    mutationLock.current = true;
    setPending('request');
    setError(null);
    setNotice(false);
    try {
      await requestPasswordReset(email.trim());
      setNotice(true);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? { message: cause.message } : { key: 'resetRequestFailed' });
    } finally {
      mutationLock.current = false;
      setPending(null);
    }
  }

  async function resetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutationLock.current || pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const token = String(fields.get('token') ?? '').trim();
    const password = String(fields.get('new-password') ?? '');
    setError(null);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      setError({ key: 'resetInvalidCode' });
      return;
    }
    if (password !== fields.get('confirm-password')) {
      setError({ key: 'resetPasswordsMismatch' });
      return;
    }
    mutationLock.current = true;
    setPending('confirm');
    try {
      await confirmPasswordReset(token, password);
      form.reset();
      onReset();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? { message: cause.message } : { key: 'resetFailed' });
    } finally {
      mutationLock.current = false;
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="password-reset-title" className="ds-container ds-auth-layout ds-auth-recovery">
      <div className="ds-auth-panel">
      <header className="space-y-3 pb-2">
        <h1 id="password-reset-title" className="ds-page-title">{text.resetTitle}</h1>
        <p className="text-sm leading-relaxed text-ink-muted">{text.resetIntro}</p>
      </header>
      <form onSubmit={requestCode} aria-busy={pending === 'request'} className="ds-auth-card ds-form">
        <div className="ds-field">
          <label htmlFor="reset-email" className="ds-label">{text.resetAccountEmail}</label>
          <input id="reset-email" type="email" inputMode="email" enterKeyHint="go" autoCapitalize="none" spellCheck={false} autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} required disabled={pending !== null} className="ds-input" />
        </div>
        <div><button type="submit" disabled={pending !== null} className="ds-btn ds-btn-secondary w-full">{pending === 'request' ? text.resetRequesting : text.resetRequestCode}</button></div>
      </form>
      {notice && <p role="status" className="ds-auth-card border-s-2 border-border ps-3 text-sm leading-relaxed text-ink-muted">{text.resetRequestNotice}</p>}
      <form method="post" onSubmit={resetPassword} aria-busy={pending === 'confirm'} className="ds-auth-card ds-form">
        <div className="ds-field">
          <label htmlFor="reset-code" className="ds-label">{text.resetCode}</label>
          <input id="reset-code" name="token" type="text" inputMode="text" enterKeyHint="next" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required disabled={pending !== null} className="ds-input" />
        </div>
        <div className="ds-field">
          <label htmlFor="reset-password" className="ds-label">{text.resetNewPassword}</label>
          <input id="reset-password" name="new-password" type="password" enterKeyHint="next" autoComplete="new-password" required aria-describedby="reset-password-help" minLength={15} maxLength={256} disabled={pending !== null} className="ds-input" />
          <p id="reset-password-help" className="ds-helper">{text.newPasswordHelp}</p>
        </div>
        <div className="ds-field">
          <label htmlFor="reset-password-confirm" className="ds-label">{text.resetConfirmPassword}</label>
          <input id="reset-password-confirm" name="confirm-password" type="password" enterKeyHint="done" autoComplete="new-password" required minLength={15} maxLength={256} disabled={pending !== null} className="ds-input" />
        </div>
        <div><button type="submit" disabled={pending !== null} className="ds-btn ds-btn-primary ds-auth-submit w-full">{pending === 'confirm' ? text.resetSubmitting : text.resetSubmit}</button></div>
      </form>
      {error && <p role="alert" className="ds-auth-card ds-alert mt-3">{'message' in error ? error.message : text[error.key]}</p>}
      <button type="button" onClick={onBack} disabled={pending !== null} className="ds-auth-card ds-btn ds-btn-ghost w-full"><ArrowLeftIcon className="size-4 shrink-0" aria-hidden="true" />{text.resetBack}</button>
      </div>
    </section>
  );
}
