import { useSyncExternalStore } from 'react';
import { messages } from './messages';

export type AppLanguage = 'en' | 'fr';

export function selectLanguage(preferences: readonly string[]): AppLanguage {
  for (const preference of preferences) {
    const language = preference.trim().toLowerCase().split(/[-_]/, 1)[0];
    if (language === 'fr' || language === 'en') return language;
  }
  return 'en';
}

export type LanguagePreference = AppLanguage | 'auto';
const languageStorageKey = 'skaters.language';

function readLanguagePreference(): LanguagePreference {
  try {
    const saved = window.localStorage.getItem(languageStorageKey);
    return saved === 'en' || saved === 'fr' ? saved : 'auto';
  } catch {
    return 'auto';
  }
}

let languagePreference = readLanguagePreference();

export function getLanguagePreference(): LanguagePreference {
  return languagePreference;
}

export function getAppLanguage(): AppLanguage {
  return languagePreference === 'auto' ? getBrowserLanguage() : languagePreference;
}

export function setLanguagePreference(preference: LanguagePreference): void {
  if (languagePreference === preference) return;
  languagePreference = preference;
  try {
    if (preference === 'auto') window.localStorage.removeItem(languageStorageKey);
    else window.localStorage.setItem(languageStorageKey, preference);
  } catch {
  }
  window.dispatchEvent(new Event('languagechange'));
}

function getBrowserLanguage(): AppLanguage {
  if (typeof navigator === 'undefined') return 'en';
  return selectLanguage(navigator.languages?.length ? navigator.languages : [navigator.language || '']);
}

export function subscribeToLanguage(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('languagechange', listener);
  return () => window.removeEventListener('languagechange', listener);
}

export function useLanguagePreference(): LanguagePreference {
  return useSyncExternalStore(subscribeToLanguage, getLanguagePreference, (): LanguagePreference => 'auto');
}

export function useLocale() {
  const language = useSyncExternalStore(subscribeToLanguage, getAppLanguage, (): AppLanguage => 'en');
  return { language, text: messages[language] };
}

if (typeof document !== 'undefined') {
  const updateDocumentLanguage = () => {
    const language = getAppLanguage();
    const text = messages[language];
    document.documentElement.lang = language;
    document.querySelector('meta[name="description"]')?.setAttribute('content', text.documentDescription);
  };
  updateDocumentLanguage();
  subscribeToLanguage(updateDocumentLanguage);
}
