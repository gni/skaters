import '@/shared/i18n/locale';
import { useLocale } from '@/shared/i18n/locale';
import { initializeAppearance } from '@/shared/styles/appearance';
import { observeKeyboardViewport } from '@/shared/platform/browser/viewport';
import { reportBrowserError } from '@/shared/platform/browser/errorReports';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { API_URL, ApiError, apiFetch, handleResponse, getMyProfile, logoutUser, sessionExpiredEvent, getSessionGeneration, subscribeToRemoteSessionChanges } from '@/shared/api/client';
import AdminReview from './screens/AdminPage';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });

type Session = { id: number; epoch: number };

function Console() {
  const { text } = useLocale();
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const busy = useRef(false);
  const revision = useRef(0);
  const remoteCheckPending = useRef(false);

  function clearSession() {
    queryClient.clear();
    setSession(null);
  }

  async function checkSession() {
    const operation = ++revision.current;
    clearSession();
    setChecking(true);
    setFailed(false);
    try {
      const profile = await getMyProfile();
      if (operation !== revision.current) return;
      if (profile.is_superuser !== true) throw new Error('Access denied');
      setSession({ id: profile.id, epoch: getSessionGeneration() });
    } catch (cause) {
      if (operation !== revision.current) return;
      clearSession();
      if (!(cause instanceof ApiError && cause.status === 401)) setFailed(true);
    } finally {
      if (operation === revision.current) setChecking(false);
    }
  }

  useEffect(() => {
    const expired = () => {
      remoteCheckPending.current = false;
      ++revision.current;
      clearSession();
      setChecking(false);
      setFailed(false);
    };
    window.addEventListener(sessionExpiredEvent, expired);
    const unsubscribe = subscribeToRemoteSessionChanges(type => {
      if (type === 'account-deleted') return;
      expired();
      if (type !== 'session-changed') return;
      if (busy.current) remoteCheckPending.current = true;
      else void checkSession();
    });
    void checkSession();
    return () => {
      ++revision.current;
      window.removeEventListener(sessionExpiredEvent, expired);
      unsubscribe();
      queryClient.clear();
    };
  }, []);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !/^[0-9]{6}$/.test(code)) return;
    busy.current = true;
    setPending(true);
    setError('');
    const body = JSON.stringify({ email, password, authenticator_code: code });
    setPassword('');
    setCode('');
    try {
      await handleResponse(await apiFetch(`${API_URL}/auth/login`, { method: 'POST', body, cache: 'no-store' }));
      await checkSession();
    } catch {
      clearSession();
      setError(text.adminSignInFailed);
    } finally {
      busy.current = false;
      setPending(false);
      if (remoteCheckPending.current) {
        remoteCheckPending.current = false;
        void checkSession();
      }
    }
  }

  async function signOut() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    ++revision.current;
    clearSession();
    try {
      await logoutUser();
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setPending(false);
      if (remoteCheckPending.current) {
        remoteCheckPending.current = false;
        void checkSession();
      }
    }
  }

  if (checking || pending && !session && !failed) return <main className="ds-container py-8"><p role="status">{text.checkingSession}</p></main>;
  if (failed) return <main className="ds-container space-y-4 py-8"><p role="alert" className="ds-alert">{text.sessionCheckFailed}</p><button className="ds-btn ds-btn-secondary" disabled={pending} onClick={() => void checkSession()}>{text.retry}</button><button className="ds-btn ds-btn-secondary" disabled={pending} onClick={() => void signOut()}>{text.profileSignOut}</button></main>;
  if (session) return <main><header className="ds-container flex items-center justify-between gap-4 py-4"><h1 className="ds-h2">Skaters Console</h1><button className="ds-btn ds-btn-secondary" disabled={pending} onClick={() => void signOut()}>{text.profileSignOut}</button></header><AdminReview key={`${session.id}:${session.epoch}`} reviewerId={session.id} sessionEpoch={session.epoch} onAuthorizationLost={() => void checkSession()} /></main>;
  return <main className="ds-container ds-auth-layout ds-auth-entry"><header className="ds-auth-heading"><h1 className="ds-page-title">Skaters Console</h1></header><form className="ds-auth-card ds-form" onSubmit={signIn}>
    <div className="ds-field"><label className="ds-label" htmlFor="console-email">{text.loginEmail}</label><input id="console-email" className="ds-input" type="email" inputMode="email" enterKeyHint="next" autoCapitalize="none" spellCheck={false} autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} disabled={pending} /></div>
    <div className="ds-field"><label className="ds-label" htmlFor="console-password">{text.loginPassword}</label><input id="console-password" className="ds-input" type="password" enterKeyHint="next" autoComplete="current-password" required maxLength={256} value={password} onChange={event => setPassword(event.target.value)} disabled={pending} /></div>
    <div className="ds-field"><label className="ds-label" htmlFor="console-code">{text.adminVerificationCode}</label><input id="console-code" className="ds-input tabular-nums" inputMode="numeric" enterKeyHint="go" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, ''))} disabled={pending} /></div>
    {error && <p role="alert" className="ds-alert">{error}</p>}
    <button className="ds-btn ds-btn-primary w-full" type="submit" disabled={pending}>{text.signIn}</button>
  </form></main>;
}

initializeAppearance();
createRoot(document.getElementById('root')!, import.meta.env.PROD ? {
  onCaughtError: () => reportBrowserError('render_caught'),
  onUncaughtError: () => reportBrowserError('render_uncaught'),
  onRecoverableError: () => reportBrowserError('render_recoverable'),
} : undefined).render(<QueryClientProvider client={queryClient}><Console /></QueryClientProvider>);
const stopKeyboardViewportObserver = observeKeyboardViewport();
import.meta.hot?.dispose(stopKeyboardViewportObserver);
