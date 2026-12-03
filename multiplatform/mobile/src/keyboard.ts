import { Keyboard } from '@capacitor/keyboard';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { getMobilePlatform } from './app-events';

export interface MobileKeyboard {
  isVisible(): boolean;
  dismiss(): Promise<boolean>;
  dispose(): Promise<void>;
}

export async function createMobileKeyboard(): Promise<MobileKeyboard> {
  getMobilePlatform();
  if (!Capacitor.isPluginAvailable('Keyboard')) {
    throw new Error('Native keyboard plugin is unavailable');
  }
  let visible = false;
  let disposed = false;
  const listeners: PluginListenerHandle[] = [];
  const viewport = window.visualViewport;
  const root = document.documentElement;

  function clearViewportInsets() {
    root.style.removeProperty('--ds-keyboard-top');
    root.style.removeProperty('--ds-keyboard-bottom');
  }

  function updateViewportInsets() {
    if (disposed || !visible || !viewport || Math.abs(viewport.scale - 1) > 0.01) {
      clearViewportInsets();
      return;
    }
    const layoutHeight = root.clientHeight;
    const top = Math.max(0, viewport.offsetTop);
    const bottom = Math.max(0, layoutHeight - viewport.height - top);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || layoutHeight <= 0 || top + bottom >= layoutHeight) {
      clearViewportInsets();
      return;
    }
    root.style.setProperty('--ds-keyboard-top', `${Math.round(top)}px`);
    root.style.setProperty('--ds-keyboard-bottom', `${Math.round(bottom)}px`);
  }

  const setVisible = (value: boolean) => {
    if (disposed) return;
    visible = value;
    updateViewportInsets();
  };

  viewport?.addEventListener('resize', updateViewportInsets);
  viewport?.addEventListener('scroll', updateViewportInsets);
  window.addEventListener('resize', updateViewportInsets);
  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    visible = false;
    viewport?.removeEventListener('resize', updateViewportInsets);
    viewport?.removeEventListener('scroll', updateViewportInsets);
    window.removeEventListener('resize', updateViewportInsets);
    clearViewportInsets();
    const results = await Promise.allSettled(listeners.map(listener => listener.remove()));
    listeners.length = 0;
    if (results.some(result => result.status === 'rejected')) {
      throw new Error('Native keyboard listener cleanup failed');
    }
  }
  try {
    listeners.push(await Keyboard.addListener('keyboardWillShow', () => setVisible(true)));
    listeners.push(await Keyboard.addListener('keyboardDidShow', () => setVisible(true)));
    listeners.push(await Keyboard.addListener('keyboardDidHide', () => setVisible(false)));
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
  return {
    isVisible: () => !disposed && visible,
    async dismiss() {
      if (disposed || !visible) return false;
      await Keyboard.hide();
      return true;
    },
    dispose,
  };
}
