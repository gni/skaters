import { normalizePath, type Plugin } from 'vite';

type Replacement = readonly [original: string, replacement: string];

// Demo-only compilation overlay. Production source files remain untouched.
// Exact, unique anchors intentionally fail the demo build if the shared UI
// changes incompatibly, rather than silently enabling real services.
const overrides: Record<string, readonly Replacement[]> = {
  'app/layouts/ExternalLinkNotice.tsx': [
    ['{deferred && <ToastNotice', '{false && deferred && <ToastNotice'],
    ['{shellUpdate && !deferred && <ToastNotice', '{false && shellUpdate && !deferred && <ToastNotice'],
  ],
  'app/layouts/Shell.tsx': [
    ['{authenticated && notice}', '<DemoLocationStatus />\n        {authenticated && notice}'],
    ['className="ds-sidebar-privacy">{text.legalNotices}</Link>', 'className="ds-sidebar-privacy">{text.legalNotices}</Link>\n              <DemoSourceLink placement="sidebar" />'],
  ],
  'features/users/screens/ProfilePage.tsx': [
    ['<SettingsLink to="/legal">{text.legalNotices}</SettingsLink>', '<SettingsLink to="/legal">{text.legalNotices}</SettingsLink>\n    <DemoSourceLink placement="profile" />'],
  ],
  'features/location/LocationContext.tsx': [
    ['if (!native && userId !== undefined && viewers.filter', 'if (false && !native && userId !== undefined && viewers.filter'],
    ['if (native || !canStartBroadcasting || userId === undefined', 'if (true || native || !canStartBroadcasting || userId === undefined'],
  ],
  'features/meetups/components/MeetupSpots.tsx': [
    // Keep sample meetups accessible from the map and meetup menu, without unsolicited popups.
    ['{incoming && !panelMode && !placement && !busy && <div', '{false && incoming && !panelMode && !placement && !busy && <div'],
    ['{incoming && (panelMode || placement) && !busy && <ToastNotice', '{false && incoming && (panelMode || placement) && !busy && <ToastNotice'],
  ],
  'features/skateparks/components/Map.tsx': [
    ['aria-label={locationControlLabel} title={locationControlLabel}', 'aria-label={`${locationControlLabel}${demoLocationSource === \'simulated\' ? \' (simulated GPS, Paris)\' : \'\'}`} title={`${locationControlLabel}${demoLocationSource === \'simulated\' ? \' (simulated GPS, Paris)\' : \'\'}`}'],
    ['status: locationStatus, toggle: handleGeolocate, supported: locationSupported, trusted: trustedLocationContext', 'status: locationStatus, toggle: handleGeolocate, supported: locationSupported, trusted: trustedLocationContext, demoLocationSource'],
  ],
  'features/skateparks/recentParkCache.ts': [
    ["const DATABASE = 'skaters-recent-public-parks';", "const DATABASE = 'skaters-demo-public-parks-v2';"],
  ],
  'features/skateparks/components/useMapLocation.ts': [
    ["const [status, setStatus] = useState<LocationStatus>('idle');", "const [status, setStatus] = useState<LocationStatus>('idle');\n  const [demoLocationSource, setDemoLocationSource] = useState<'idle' | 'real' | 'simulated'>('idle');"],
    ['const onPosition: PositionCallback = ({ coords }) => {', 'const onPosition: PositionCallback = (fix) => {\n      const { coords } = fix;'],
    ['const position: [number, number] = [coords.latitude, coords.longitude];', "setDemoLocationSource(isSimulatedPosition(fix) ? 'simulated' : 'real');\n      const position: [number, number] = [coords.latitude, coords.longitude];"],
    ['hasFix.current = false;\n    setStatus', "hasFix.current = false;\n    setDemoLocationSource('idle');\n    setStatus"],
    ['return { status, toggle, supported, trusted };', 'return { status, toggle, supported, trusted, demoLocationSource };'],
    ['if (!receivedFix && explicit && !isNativePlatformRuntime())', 'if (false && !receivedFix && explicit && !isNativePlatformRuntime())'],
    ['if (isNativePlatformRuntime() || !trusted || !supported || !navigator.permissions)', 'if (true || isNativePlatformRuntime() || !trusted || !supported || !navigator.permissions)'],
  ],
  'shared/config.ts': [
    ["geocoderBase: mapEndpoint(import.meta.env.VITE_GEOCODER_BASE, 'https://nominatim.openstreetmap.org'),", "geocoderBase: demoGeocoderEndpoint(import.meta.env.VITE_GEOCODER_BASE),"],
    ['export const config = Object.freeze({', `function demoGeocoderEndpoint(value: unknown): string {
  const fallback = 'https://nominatim.openstreetmap.org';
  if (typeof value !== 'string' || value === '' || value.startsWith('/')) return mapEndpoint(value, fallback);
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Demo geocoder requires a public HTTPS base without credentials, query or fragment');
  }
  return url.href.replace(/\\/$/, '');
}

export const config = Object.freeze({`],
  ],
  'shared/platform/browser/maps.ts': [
    ["credentials: 'omit',", "credentials: 'omit',\n      referrerPolicy: 'strict-origin',\n      redirect: 'error',"],
  ],
  'shared/platform/chunkRecovery.ts': [
    ["if (isNativePlatformRuntime() || getConnectivityHint() === 'offline') return false;", "return false;\n  if (isNativePlatformRuntime() || getConnectivityHint() === 'offline') return false;"],
  ],
  'shared/platform/index.ts': [
    ['return currentRuntime() !== undefined || window.isSecureContext;', 'return true; // Demo adapter handles secure-context checks and simulated fallback.'],
    ["return currentRuntime() === undefined && window.location.protocol === 'https:';", 'return currentRuntime() === undefined;'],
    ["return window.location.protocol === 'https:' && typeof WebSocket !== 'undefined' ? browserLocationSocket : undefined;", 'return browserLocationSocket;'],
  ],
  'shared/ui/ToastRegion.tsx': [
    // Only the latest notification is displayed, with no backlog to dismiss.
    ['setEntries(previous => [...previous.filter(item => item.id !== entry.id), entry]);', 'setEntries([entry]);'],
    ['    register({ id, message, kind, announce, onDismiss: duration > 0 || onDismiss ? dismiss : undefined });\n    if (duration > 0) timer = window.setTimeout(dismiss, duration);', "    const maximumDuration = kind === 'error' ? 6000 : kind === 'success' ? 4000 : 3000;\n    const visibleDuration = duration > 0 ? Math.min(duration, maximumDuration) : maximumDuration;\n    register({ id, message, kind, announce, onDismiss: dismiss });\n    timer = window.setTimeout(dismiss, visibleDuration);"],
  ],
};

export function demoBuildOverrides(source: string): Plugin {
  return {
    name: 'skaters-demo-overrides',
    enforce: 'pre',
    transform(code, id) {
      const path = normalizePath(id).split('?')[0];
      if (!path.startsWith(`${source}/`)) return;
      const relative = path.slice(source.length + 1);
      const patches = overrides[relative];
      if (!patches) return;
      let result = code;
      for (const [original, replacement] of patches) {
        const at = result.indexOf(original);
        if (at === -1 || result.indexOf(original, at + original.length) !== -1) {
          this.error(`Demo override needs updating: ${relative}: ${original}`);
        }
        result = result.slice(0, at) + replacement + result.slice(at + original.length);
      }
      if (relative === 'app/layouts/Shell.tsx') result = "import { DemoLocationStatus, DemoSourceLink } from '@/demo/LocationStatus';\n" + result;
      if (relative === 'features/users/screens/ProfilePage.tsx') result = "import { DemoSourceLink } from '@/demo/LocationStatus';\n" + result;
      if (relative === 'features/skateparks/components/useMapLocation.ts') result = "import { isSimulatedPosition } from '@/demo/location';\n" + result;
      return { code: result, map: null };
    },
  };
}
