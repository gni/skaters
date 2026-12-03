import { useLocale } from '@/shared/i18n/locale';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { TERMS_VERSION } from '@/shared/config/legal';
import { useCapabilities } from '@/shared/api/CapabilitiesContext';
import { useAuth } from '../index';
import { PasswordResetPanel } from '../index';

export default function LoginPage() {
  const { text } = useLocale();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [isYouth, setIsYouth] = useState<boolean | null>(null);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [wantsSignup, setWantsSignup] = useState(false);
  const capabilities = useCapabilities();
  const signupEnabled = capabilities?.public_registration === true;
  const youthSignupEnabled = capabilities?.youth_registration === true;
  const isLogin = !signupEnabled || !wantsSignup;
  const [showRecovery, setShowRecovery] = useState(false);
  const [resetNotice, setResetNotice] = useState(false);
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState('');
  const [accessFailed, setAccessFailed] = useState(false);
  const { signIn, signUp } = useAuth();
  const heading = isLogin ? text.signIn : text.createAccount;

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || loading || (!isLogin && (!acceptTerms || isYouth === null || (isYouth && !youthSignupEnabled)))) return;
    submitting.current = true;
    setLoading(true);
    setError(''); setAccessFailed(false);
    setResetNotice(false);
    try {
      if (isLogin) await signIn(email, password);
      else if (isYouth !== null && acceptTerms) await signUp(email, password, isYouth, TERMS_VERSION);
    } catch (cause) {
      if (cause instanceof Error && cause.message) setError(cause.message);
      else setAccessFailed(true);
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  if (showRecovery) {
    return <PasswordResetPanel initialEmail={email} onBack={() => setShowRecovery(false)} onReset={() => {
      setShowRecovery(false);
      setResetNotice(true);
    }} />;
  }

  return (
    <section aria-labelledby="account-title" className="ds-container ds-auth-layout ds-auth-entry">
      <div className="ds-auth-panel">
      <header className="ds-auth-heading">
        <h1 id="account-title" className="ds-page-title">{heading}</h1>
        <p className="mt-2 text-sm text-ink-muted">{isLogin ? text.loginIntro : text.signupIntro}</p>
      </header>
      <div className="ds-auth-card">
        {isLogin && resetNotice && <p role="status" className="mt-4 text-sm text-success">{text.passwordResetNotice}</p>}
        <form onSubmit={handleAuth} aria-busy={loading} className="ds-form ds-auth-form">
          <div className="ds-field">
            <label className="ds-label" htmlFor="account-email">{text.loginEmail}</label>
            <input id="account-email" type="email" inputMode="email" enterKeyHint="next" autoCapitalize="none" spellCheck={false} autoComplete={isLogin ? 'username' : 'email'} value={email} onChange={event => { setEmail(event.target.value); setError(''); setAccessFailed(false); }} required disabled={loading} className="ds-input" />
          </div>
          <div className="ds-field">
            <label className="ds-label" htmlFor="account-password">{text.loginPassword}</label>
            <div className="flex items-center gap-2">
              <input id="account-password" type={passwordVisible ? 'text' : 'password'} enterKeyHint={isLogin ? 'go' : 'done'} autoComplete={isLogin ? 'current-password' : 'new-password'} autoCapitalize="none" spellCheck={false} value={password} onChange={event => { setPassword(event.target.value); setError(''); setAccessFailed(false); }} required aria-describedby={isLogin ? undefined : 'account-password-help'} minLength={isLogin ? undefined : 15} maxLength={256} disabled={loading} className="ds-input min-w-0 flex-1" />
              <button type="button" aria-controls="account-password" aria-label={passwordVisible ? text.loginHidePassword : text.loginShowPassword} disabled={loading} onClick={() => setPasswordVisible(visible => !visible)} className="ds-btn ds-btn-secondary shrink-0">{passwordVisible ? text.loginHide : text.loginShow}</button>
            </div>
          </div>
          {!isLogin && <p id="account-password-help" className="ds-helper">{text.newPasswordHelp}</p>}

          {!isLogin && <fieldset className="ds-field" disabled={loading} aria-describedby="account-type-help">
            <legend className="ds-label">{text.loginAccountType}</legend>
            <label className="flex items-center gap-3 text-sm">
              <input type="radio" name="account-type" value="standard" className="size-4 accent-primary" checked={isYouth === false} onChange={() => setIsYouth(false)} required />
              {text.standardAccount}
            </label>
            {youthSignupEnabled && <label className="flex items-center gap-3 text-sm">
              <input type="radio" name="account-type" value="younger" className="size-4 accent-primary" checked={isYouth === true} onChange={() => setIsYouth(true)} required />
              {text.youngerAccount}
            </label>}
            <p id="account-type-help" className="ds-helper">{youthSignupEnabled ? text.youngerAccountHelp : text.youngerSignupClosed}</p>
          </fieldset>}
          {!isLogin && <div className="ds-field">
            {youthSignupEnabled && <p className="ds-helper">{text.legalYouthInformation}</p>}
            <Link to="/terms" className="text-sm font-medium text-accent-text underline underline-offset-2">{text.legalTerms}</Link>
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" required checked={acceptTerms} onChange={event => setAcceptTerms(event.target.checked)} disabled={loading} className="mt-0.5 size-4 shrink-0 accent-primary" />
              <span>{text.legalAcceptTerms}</span>
            </label>
            <p className="ds-helper">{text.legalPrivacyInformation} <Link to="/privacy" className="text-accent-text underline underline-offset-2">{text.shellPrivacyTitle}</Link></p>
          </div>}
          {(error || accessFailed) && <p role="alert" className="ds-alert">{error || text.accountAccessFailed}</p>}
          <div className="ds-form-footer">
            <button type="submit" disabled={loading || (!isLogin && (!acceptTerms || isYouth === null || (isYouth && !youthSignupEnabled)))} className="ds-btn ds-btn-primary ds-auth-submit w-full">{loading ? (isLogin ? text.signingIn : text.creatingAccount) : heading}</button>
          </div>
        </form>
        {isLogin && <div className="mt-3">
          <button type="button" disabled={loading} onClick={() => {
            setError(''); setAccessFailed(false);
            setResetNotice(false);
            setPassword('');
            setPasswordVisible(false);
            setShowRecovery(true);
          }} className="ds-btn ds-btn-ghost">{text.loginForgotPassword}</button>
        </div>}
        {signupEnabled && <p className="mt-4 text-sm text-ink-muted">
          {isLogin ? text.newHere : text.alreadyHaveAccount}{' '}
          <button type="button" disabled={loading} onClick={() => { setError(''); setAccessFailed(false); setPassword(''); setPasswordVisible(false); setIsYouth(null); setAcceptTerms(false); setWantsSignup(value => !value); }} className="inline-flex items-center rounded-sm font-medium text-accent-text underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-accent-ring disabled:opacity-50 pointer-coarse:min-h-[var(--ds-button-size)] pointer-coarse:px-2">{isLogin ? text.createAccount : text.signIn}</button>
        </p>}
      </div>
      </div>
    </section>
  );
}
