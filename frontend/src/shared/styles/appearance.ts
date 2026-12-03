import { useSyncExternalStore } from 'react';

export const accentColors = ['blue', 'emerald', 'rose', 'orange', 'navy', 'azure'] as const;
export const locationColors = ['violet', ...accentColors] as const;
export const fontSizes = ['sm', 'base', 'lg'] as const;

export type AccentColor = typeof accentColors[number];
export type LocationColor = typeof locationColors[number];
export type FontSize = typeof fontSizes[number];
export type AppearanceTheme = 'light' | 'dark';
export type ThemePreference = AppearanceTheme | 'auto';

const COLOR_KEY = 'skaters-color';
const LOCATION_COLOR_KEY = 'skaters-location-color';
const FONT_SIZE_KEY = 'skaters-font-size';
const THEME_KEY = 'skaters-theme';

function isAccentColor(value: unknown): value is AccentColor {
  return accentColors.some(color => color === value);
}

function isLocationColor(value: unknown): value is LocationColor {
  return locationColors.some(color => color === value);
}

function isFontSize(value: unknown): value is FontSize {
  return fontSizes.some(size => size === value);
}

function readPreference(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writePreference(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* Appearance remains usable without storage. */ }
}

export function initializeAppearance(): void {
  const root = document.documentElement;
  const color = readPreference(COLOR_KEY);
  const locationColor = readPreference(LOCATION_COLOR_KEY);
  const fontSize = readPreference(FONT_SIZE_KEY);
  root.dataset.color = isAccentColor(color) ? color : 'blue';
  root.dataset.locationColor = isLocationColor(locationColor) ? locationColor : 'emerald';
  root.dataset.fontSize = isFontSize(fontSize) ? fontSize : 'base';

  // The browser entry point already initializes its theme before first paint.
  // Native entry points use this fallback when mounting the shared application.
  if (root.dataset.themePreference === 'auto' || root.dataset.themePreference === 'light' || root.dataset.themePreference === 'dark') return;

  const storedTheme = readPreference(THEME_KEY);
  const preference = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = (theme: AppearanceTheme) => {
    root.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0f1115' : '#f6f7f9');
  };

  const initialPreference: ThemePreference = storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : 'auto';
  root.dataset.themePreference = initialPreference;
  apply(initialPreference === 'auto' ? (preference.matches ? 'dark' : 'light') : initialPreference);
  preference.addEventListener('change', event => {
    if (root.dataset.themePreference === 'auto') apply(event.matches ? 'dark' : 'light');
  });
}

export function setAccentColor(color: AccentColor): void {
  if (!isAccentColor(color)) return;
  document.documentElement.dataset.color = color;
  writePreference(COLOR_KEY, color);
}

export function setLocationColor(color: LocationColor): void {
  if (!isLocationColor(color)) return;
  document.documentElement.dataset.locationColor = color;
  writePreference(LOCATION_COLOR_KEY, color);
}

export function setFontSize(size: FontSize): void {
  if (!isFontSize(size)) return;
  document.documentElement.dataset.fontSize = size;
  writePreference(FONT_SIZE_KEY, size);
}

export function readAppearanceTheme(): AppearanceTheme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function setAppearanceTheme(preference: ThemePreference): void {
  const root = document.documentElement;
  const theme = preference === 'auto' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : preference;
  root.setAttribute('data-theme-switching', '');
  root.dataset.themePreference = preference;
  root.dataset.theme = theme;
  const canvas = theme === 'dark' ? '#0f1115' : '#f6f7f9';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    root.removeAttribute('data-theme-switching');
  }));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', canvas);
  writePreference(THEME_KEY, preference);
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-theme-preference', 'data-color', 'data-location-color', 'data-font-size'],
  });
  return () => observer.disconnect();
}

function readAccentColor(): AccentColor {
  const color = document.documentElement.dataset.color;
  return isAccentColor(color) ? color : 'blue';
}

function readLocationColor(): LocationColor {
  const color = document.documentElement.dataset.locationColor;
  return isLocationColor(color) ? color : 'emerald';
}

function readFontSize(): FontSize {
  const size = document.documentElement.dataset.fontSize;
  return isFontSize(size) ? size : 'base';
}

function readThemePreference(): ThemePreference {
  const preference = document.documentElement.dataset.themePreference;
  return preference === 'light' || preference === 'dark' ? preference : 'auto';
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, readThemePreference);
}

export function useAppearanceTheme(): AppearanceTheme {
  return useSyncExternalStore(subscribe, readAppearanceTheme);
}

export function useAccentColor(): AccentColor {
  return useSyncExternalStore(subscribe, readAccentColor);
}

export function useLocationColor(): LocationColor {
  return useSyncExternalStore(subscribe, readLocationColor);
}

export function useFontSize(): FontSize {
  return useSyncExternalStore(subscribe, readFontSize);
}
