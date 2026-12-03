import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

export type MobilePlatform = 'android' | 'ios';
export type RemoveListener = () => Promise<void>;

export function getMobilePlatform(): MobilePlatform {
  const platform = Capacitor.getPlatform();
  if (!Capacitor.isNativePlatform() || (platform !== 'android' && platform !== 'ios')) {
    throw new Error('Native mobile runtime is unavailable');
  }
  return platform;
}

function requireAppPlugin(): void {
  getMobilePlatform();
  if (!Capacitor.isPluginAvailable('App')) {
    throw new Error('Native application lifecycle is unavailable');
  }
}

export async function subscribeAndroidBack(onBack: () => void): Promise<RemoveListener> {
  requireAppPlugin();
  if (getMobilePlatform() !== 'android') return async () => undefined;
  let active = true;
  const listener = await App.addListener('backButton', () => {
    if (active) onBack();
  });
  return async () => {
    active = false;
    await listener.remove();
  };
}

export async function getInstalledAppVersion(): Promise<string | null> {
  requireAppPlugin();
  try {
    const info = await App.getInfo();
    return typeof info.version === 'string' ? info.version : null;
  } catch { return null; }
}

export async function getLaunchUrl(): Promise<string | null> {
  requireAppPlugin();
  const launch = await App.getLaunchUrl();
  return typeof launch?.url === 'string' ? launch.url : null;
}

export async function subscribeAppUrlOpen(onUrl: (url: string) => void): Promise<RemoveListener> {
  requireAppPlugin();
  let active = true;
  const listener = await App.addListener('appUrlOpen', event => {
    if (active && typeof event.url === 'string') onUrl(event.url);
  });
  return async () => {
    active = false;
    await listener.remove();
  };
}

export async function getAppActive(): Promise<boolean> {
  requireAppPlugin();
  return (await App.getState()).isActive;
}

export async function subscribeAppBackground(onBackground: () => void): Promise<RemoveListener> {
  requireAppPlugin();
  let active = true;
  const notify = () => { if (active) onBackground(); };
  const listener = getMobilePlatform() === 'ios'
    ? await App.addListener('pause', notify)
    : await App.addListener('appStateChange', state => { if (!state.isActive) notify(); });
  return async () => {
    active = false;
    await listener.remove();
  };
}

export async function subscribeAppActivity(onChange: (active: boolean) => void): Promise<RemoveListener> {
  requireAppPlugin();
  let active = true;
  const listener = await App.addListener('appStateChange', state => {
    if (active) onChange(state.isActive);
  });
  return async () => {
    active = false;
    await listener.remove();
  };
}
