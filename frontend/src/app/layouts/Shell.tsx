import { setLanguagePreference, useLanguagePreference, useLocale } from '@/shared/i18n/locale';
import { useAppearanceTheme, setAppearanceTheme } from '@/shared/styles/appearance';
import { isWideLayout, subscribeToWideLayout, useConnectivityHint } from '@/shared/platform';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react';
import { CheckIcon, GlobeAltIcon, MoonIcon, SunIcon } from '@heroicons/react/24/outline';
import { useAuth } from '@/features/auth';
import { useLocation as useLiveLocation, broadcastStatusMessage, isBroadcastFailure } from '@/features/location';
import Navbar, { workspaceRoutes } from './Navbar';
import NativeRecordingStatus from './NativeRecordingStatus';
import ClientUpgradeNotice from './ClientUpgradeNotice';

function DesktopLanguageMenu({ visibleOnMobile = false, inSidebar = false }: { visibleOnMobile?: boolean; inSidebar?: boolean }) {
  const { text } = useLocale();
  const preference = useLanguagePreference();
  const options = [
    { value: 'auto', label: text.profileLanguageAutomatic, lang: undefined },
    { value: 'en', label: 'English', lang: 'en' },
    { value: 'fr', label: 'Français', lang: 'fr' },
  ] as const;

  return <div className={visibleOnMobile || inSidebar ? 'shrink-0' : 'hidden shrink-0 lg:block'}>
    <Menu>
      <MenuButton aria-label={text.profileChangeLanguage} title={text.profileChangeLanguage} className="ds-btn ds-btn-icon ds-btn-ghost data-open:bg-secondary">
        <GlobeAltIcon className="size-4 shrink-0" aria-hidden="true" />
      </MenuButton>
      <MenuItems anchor={inSidebar ? 'top start' : 'bottom end'} className="z-40 w-60 rounded-xl border border-border bg-surface-overlay p-1.5 text-ink shadow-lg [--anchor-gap:0.5rem] [--anchor-padding:0.75rem] focus:outline-none">
        <div role="presentation" className="px-2.5 pt-1.5 pb-1 text-xs font-semibold text-ink-muted">{text.profileLanguage}</div>
        {options.map(({ value, label, lang }) => <MenuItem key={value}>
          <button type="button" lang={lang} aria-current={preference === value ? 'true' : undefined} onClick={() => setLanguagePreference(value)} className="flex min-h-[var(--ds-button-size)] w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1 text-start text-sm data-focus:bg-secondary aria-current:font-semibold">
            <span>{label}</span>
            {preference === value && <CheckIcon className="size-4 shrink-0 text-accent-text" aria-hidden="true" />}
          </button>
        </MenuItem>)}
      </MenuItems>
    </Menu>
  </div>;
}





export default function Shell({ children, authenticated = false, notice }: { children: ReactNode; authenticated?: boolean; notice?: ReactNode }) {
  const { text } = useLocale();
  const theme = useAppearanceTheme();
  const connectivity = useConnectivityHint();
  const desktop = useSyncExternalStore(subscribeToWideLayout, isWideLayout);
  const { pathname } = useLocation();
  const desktopNavigation = authenticated && desktop;
  const compactNavigation = pathname === '/';
  const immersiveMap = authenticated && !desktop && compactNavigation;
  const mainRef = useRef<HTMLElement>(null);
  const previousPathname = useRef(pathname);
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (previousPathname.current === pathname || !main) return;
    previousPathname.current = pathname;
    main.scrollTop = 0;
    const frame = window.requestAnimationFrame(() => {
      if (!main.contains(document.activeElement)) main.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pathname]);
  const { user, sessionEpoch } = useAuth();
  const { isBroadcasting, broadcastStatus, stopBroadcasting } = useLiveLocation();
  const sharingStatus = text[broadcastStatusMessage[broadcastStatus]];
  const route = workspaceRoutes.find(item => item.to === pathname);
  const title = pathname === '/privacy' ? text.shellPrivacyTitle : pathname === '/terms' ? text.legalTerms : pathname === '/legal' ? text.legalNotices : pathname === '/offline-maps' ? text.offlineMaps : route ? text[route.label] : pathname === '/login' ? text.signIn : text.navMap;
  useEffect(() => { document.title = `${title} | skaters.fr`; }, [title]);
  function toggleTheme() {
    setAppearanceTheme(theme === 'dark' ? 'light' : 'dark');
  }


  const brand = <Link to="/" className="ds-brand">
    <svg viewBox="0 0 32 32" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 11l4 4h18l4-4M10 15v4m12-4v4" />
      <circle cx="10" cy="22" r="3" />
      <circle cx="22" cy="22" r="3" />
    </svg>
    <span>skaters.fr</span>
  </Link>;
  const ThemeIcon = theme === 'dark' ? SunIcon : MoonIcon;
  const themeToggle = <button type="button" className="ds-btn ds-btn-icon ds-btn-ghost" aria-label={text.darkTheme} aria-pressed={theme === 'dark'} title={theme === 'dark' ? text.switchToLight : text.switchToDark} onClick={toggleTheme}><ThemeIcon className="size-4" aria-hidden="true" /></button>;
  return (
    <>
      <a className="ds-skip-link" href="#main">{text.skipToContent}</a>
      <div className="ds-shell">
        {!authenticated && <header className="ds-topbar">
          <div className="ds-topbar-left">{brand}</div>
          <div className="ds-topbar-right">
            {themeToggle}
            <DesktopLanguageMenu visibleOnMobile />
          </div>
        </header>}
        <div className="ds-shell-notices">
       <ClientUpgradeNotice />
        <div role="status" className={connectivity === 'offline' ? 'shrink-0 border-b border-border bg-surface px-4 py-2 text-sm text-ink' : 'sr-only'}>
          {connectivity === 'offline' ? text.connectivityOffline : ''}
        </div>
        {authenticated && notice}
        {authenticated && user && sessionEpoch !== null && pathname !== '/freeride' && <NativeRecordingStatus key={`${user.id}:${sessionEpoch}`} sessionEpoch={sessionEpoch} />}
        {authenticated && compactNavigation && <span role="status" className="sr-only">{isBroadcasting ? sharingStatus : ''}</span>}
        {authenticated && pathname !== '/' && pathname !== '/crew' && isBroadcastFailure(broadcastStatus) && <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2"><p role="alert" className="text-sm">{sharingStatus}</p><Link to="/crew" className="ds-btn ds-btn-secondary">{text.navCrew}</Link></div>}
        {authenticated && isBroadcasting && !compactNavigation && <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-surface px-4 py-1">
          <p role="status" className="text-sm font-medium">{sharingStatus}</p>
          <button type="button" className="ds-btn ds-btn-danger" onClick={() => { stopBroadcasting(); mainRef.current?.focus({ preventScroll: true }); }}>{broadcastStatus === 'active' ? text.stopSharing : text.crewBroadcastCancelStart}</button>
        </div>}
        </div>
        <div className={`ds-body${immersiveMap ? ' ds-mobile-map-body' : ''}`}>
          {desktopNavigation && <aside className="ds-sidebar ds-workspace-sidebar">
            <div className="ds-sidebar-brand shrink-0">{brand}</div>
            <Navbar placement="sidebar" />
            <footer className="ds-sidebar-footer shrink-0">
              <div className="flex items-center gap-1">
                {themeToggle}
                <DesktopLanguageMenu inSidebar />
              </div>
              <Link to="/privacy" aria-current={pathname === '/privacy' ? 'page' : undefined} className="ds-sidebar-privacy">{text.shellPrivacy}</Link>
              <Link to="/terms" aria-current={pathname === '/terms' ? 'page' : undefined} className="ds-sidebar-privacy">{text.legalTerms}</Link>
              <Link to="/legal" aria-current={pathname === '/legal' ? 'page' : undefined} className="ds-sidebar-privacy">{text.legalNotices}</Link>
            </footer>
          </aside>}
          <main ref={mainRef} id="main" tabIndex={-1} className="ds-main">{children}</main>
        </div>
        {authenticated && !desktopNavigation && <Navbar placement="bottom" />}
      </div>
    </>
  );
}
