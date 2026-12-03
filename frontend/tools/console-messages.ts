import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { messages } from '../src/shared/i18n/messages.ts';

// Keep one canonical translation source. The console deliberately ships only
// its reviewed subset, while public/native builds retain the full dictionary.
const keys = [
  'adminSignInFailed', 'adminVerificationCode', 'checkingSession', 'country', 'countryNotSet',
  'documentDescription', 'featureDisplayFailed', 'featureRetryNamed', 'homeCancel', 'invalidServerResponse',
  'logPark', 'loginEmail', 'loginPassword', 'mapLatitude', 'mapLongitude', 'mapTileSource',
  'mapTilesCoverageLimited', 'mapTilesDownloaded', 'mapTilesFocusRegion', 'mapTilesLocalCoverage',
  'mapTilesOnline', 'mapTilesRefreshInstalled', 'mapTilesRetryLocal', 'mapTilesSessionPreference',
  'navigation', 'offlineMaps', 'offlineMapsChecking', 'offlineMapsEmpty', 'offlineMapsStorageFailed',
  'offlineMapsTileUnavailable', 'profileSignOut', 'rateLimitReached', 'rateLimitWait', 'reauthConfirm',
  'reauthConfirmed', 'reauthConfirming', 'reauthDescription', 'reauthFailed', 'reauthPassword', 'reauthTitle',
  'refreshShowingPrevious', 'refreshingContent', 'retry', 'rideLoadMore', 'scrollLeft', 'scrollRight',
  'search', 'sessionCheckFailed', 'signIn',
] as const satisfies readonly (keyof typeof messages.en)[];
const source = fileURLToPath(new URL('../src/shared/i18n/messages.ts', import.meta.url)).replaceAll('\\', '/');
const srcRoot = fileURLToPath(new URL('../src/', import.meta.url)).replaceAll('\\', '/');
const allowed = new Set<string>(keys);

export function consoleMessages(): Plugin {
  const subset = Object.fromEntries((['en', 'fr'] as const).map(language => [language,
    Object.fromEntries(keys.map(key => {
      const value = messages[language][key];
      if (typeof value !== 'string') throw new Error(`Missing console message: ${language}.${key}`);
      return [key, value];
    }))
  ]));
  return {
    name: 'skaters-console-messages',
    enforce: 'pre',
    transform(_code, id) {
      if (id.replaceAll('\\', '/') !== source) return;
      return { code: `export const messages = ${JSON.stringify(subset)};`, map: null };
    },
    generateBundle(_options, bundle) {
      // Fail a build that introduces an unreviewed translation reference in a
      // retained console module. Dynamic lookup of message keys is not supported.
      const omitted = Object.keys(messages.en).filter(key => !allowed.has(key));
      const seen = new Set<string>();
      for (const artifact of Object.values(bundle)) {
        if (artifact.type !== 'chunk') continue;
        for (const raw of Object.keys(artifact.modules)) {
          const id = raw.replaceAll('\\', '/');
          if (!id.startsWith(srcRoot) || id === source || seen.has(id) || !/\.tsx?$/.test(id)) continue;
          seen.add(id);
          const content = readFileSync(id, 'utf8');
          for (const key of omitted) {
            if (new RegExp(`\\b${key}\\b`).test(content)) this.error(`Console translation review required: ${key} in ${id.slice(srcRoot.length)}`);
          }
        }
      }
    },
  };
}
