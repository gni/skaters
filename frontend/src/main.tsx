import { createBrowserRouter } from 'react-router-dom';
import { createApplicationRoutes, mountApplication } from './app/bootstrap';
import { isWideLayout } from './shared/platform';
import { installBrowserPageRestoreProtection } from './shared/platform/browser/lifecycle';
import { observeKeyboardViewport } from './shared/platform/browser/viewport';
import { installChunkRecovery } from './shared/platform/chunkRecovery';
import { installPublicShell } from './shared/platform/browser/publicShell';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');

function seedMobileMapBackEntry() {
  const { history, location } = window;
  if (isWideLayout()) return;
  if (!/^\/(freeride|logbook|crew|profile)\/?$/i.test(location.pathname)) return;
  const entry = history.state;
  if (entry?.idx != null && entry.idx !== 0) return;

  const currentUrl = `${location.pathname}${location.search}${location.hash}`;
  try {
    history.replaceState({ idx: 0 }, '', '/');
    try {
      history.pushState({ ...entry, idx: 1 }, '', currentUrl);
    } catch {
      history.replaceState(entry, '', currentUrl);
    }
  } catch {
  }
}

seedMobileMapBackEntry();
const stopChunkRecovery = installChunkRecovery();
import.meta.hot?.dispose(stopChunkRecovery);
const router = createBrowserRouter(createApplicationRoutes());
mountApplication(root, router);
installPublicShell();

installBrowserPageRestoreProtection();
const stopKeyboardViewportObserver = observeKeyboardViewport();
import.meta.hot?.dispose(stopKeyboardViewportObserver);
