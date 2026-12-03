// Public, build-time configuration only. Never place secrets in Vite variables.
function mapEndpoint(value: unknown, fallback: string): string {
  if (value === undefined || value === '') return fallback;
  if (typeof value !== 'string' || !/^\/[^/\\]/.test(value) || /[\\?#\s]/.test(value)) {
    throw new Error('Map service configuration must use a same-origin path');
  }
  return value.replace(/\/$/, '');
}

function satelliteConfiguration() {
  const rawUrl = import.meta.env.VITE_SATELLITE_TILE_URL;
  const credit = import.meta.env.VITE_SATELLITE_ATTRIBUTION;
  const creditUrl = import.meta.env.VITE_SATELLITE_ATTRIBUTION_URL;
  if (!rawUrl || typeof credit !== 'string' || !credit.trim() || credit.length > 240 || typeof creditUrl !== 'string') return null;
  try {
    const url = mapEndpoint(rawUrl, '');
    if (!['{z}', '{x}', '{y}'].every(part => url.includes(part))) return null;
    const attribution = new URL(creditUrl);
    if (attribution.protocol !== 'https:' || attribution.username || attribution.password) return null;
    const maxNativeZoom = Number(import.meta.env.VITE_SATELLITE_MAX_NATIVE_ZOOM ?? 18);
    if (!Number.isInteger(maxNativeZoom) || maxNativeZoom < 9 || maxNativeZoom > 22) return null;
    return Object.freeze({ url, credit: credit.trim(), creditUrl: attribution.href, maxNativeZoom });
  } catch { return null; }
}

export const config = Object.freeze({
  satellite: satelliteConfiguration(),
  apiBase: '/api',
  mapTileUrl: mapEndpoint(import.meta.env.VITE_MAP_TILE_URL, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
  geocoderBase: mapEndpoint(import.meta.env.VITE_GEOCODER_BASE, 'https://nominatim.openstreetmap.org'),
  // Enable only when the configured local service explicitly supports autocomplete.
  geocoderAutocomplete: import.meta.env.VITE_GEOCODER_AUTOCOMPLETE === 'true' && import.meta.env.VITE_GEOCODER_BASE === '/maps/geocoder',
});
