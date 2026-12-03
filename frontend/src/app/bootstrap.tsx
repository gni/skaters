import '@/shared/i18n/locale';
import { initializeAppearance } from '@/shared/styles/appearance';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider, type RouteObject } from 'react-router-dom';
import type { ComponentProps } from 'react';
import App from './App';
import AppErrorScreen from './AppErrorScreen';
import ExternalLinkNotice from './layouts/ExternalLinkNotice';
import { ToastProvider } from '@/shared/ui/ToastRegion';
import { reportBrowserError } from '@/shared/platform/browser/errorReports';
import { isNativePlatformRuntime } from '@/shared/platform';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@/shared/styles/styles.css';

type ApplicationRouter = ComponentProps<typeof RouterProvider>['router'];

export function createApplicationRoutes(): RouteObject[] {
  return [{ path: '*', element: <App />, errorElement: <AppErrorScreen /> }];
}

export function mountApplication(container: HTMLElement, router: ApplicationRouter): () => void {
  initializeAppearance();
  // Start loading the primary workspace while authentication is being verified.
  // Importing the module does not mount it or expose authenticated data.
  if (router.state.location.pathname === '/') {
    void import('@/pages/HomePage').catch(() => undefined);
  }
  const root = createRoot(container, import.meta.env.PROD && !isNativePlatformRuntime() ? {
    onCaughtError: () => reportBrowserError('render_caught'),
    onUncaughtError: () => reportBrowserError('render_uncaught'),
    onRecoverableError: () => reportBrowserError('render_recoverable'),
  } : undefined);
  root.render(
    <StrictMode>
      <ToastProvider>
        <RouterProvider router={router} />
        <ExternalLinkNotice />
      </ToastProvider>
    </StrictMode>,
  );
  return () => root.unmount();
}
