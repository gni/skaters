import type { GeocoderOperation, PlatformMapServices } from '../contracts';

export interface NativeGeocoderBridge {
  request(operation: GeocoderOperation, query: string, signal?: AbortSignal): Promise<{ status: number; body: string }>;
}

export interface NativeMapBridge extends NativeGeocoderBridge {
  tile(z: number, x: number, y: number, signal?: AbortSignal): Promise<string>;
}

const MAX_TILE_BASE64_LENGTH = Math.ceil(512 * 1024 / 3) * 4;
const MAX_RESPONSE_BYTES = 1024 * 1024;

function validateQuery(operation: GeocoderOperation, params: URLSearchParams): string {
  const query = new URLSearchParams(params);
  const keys = [...query.keys()];
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate geocoding parameter');

  if (operation === 'search') {
    const address = query.get('q')?.trim();
    if (keys.some(key => key !== 'q' && key !== 'format') || query.get('format') !== 'json' || !address || address.length > 300) {
      throw new Error('Invalid address search');
    }
    query.set('q', address);
  } else if (operation === 'reverse') {
    const lat = query.get('lat');
    const lon = query.get('lon');
    if (keys.some(key => !['format', 'lat', 'lon'].includes(key)) || query.get('format') !== 'jsonv2' ||
        !lat?.trim() || !lon?.trim() || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon)) ||
        Math.abs(Number(lat)) > 90 || Math.abs(Number(lon)) > 180) {
      throw new Error('Invalid reverse geocoding coordinates');
    }
  } else {
    throw new Error('Unsupported geocoding operation');
  }
  return query.toString();
}

export function createNativeMapServices(bridge: NativeMapBridge): PlatformMapServices {
  return {
    getTileUrl: () => null,
    async loadTile(z, x, y, signal) {
      signal?.throwIfAborted();
      if (!Number.isInteger(z) || z < 0 || z > 19 || !Number.isInteger(x) || !Number.isInteger(y) ||
          x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
        throw new Error('Invalid map tile coordinates');
      }
      const encoded = await bridge.tile(z, x, y, signal);
      signal?.throwIfAborted();
      if (typeof encoded !== 'string' || encoded.length > MAX_TILE_BASE64_LENGTH ||
          encoded.length % 4 !== 0 || !encoded.startsWith('iVBORw0KGgo') || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        throw new Error('Invalid native map tile');
      }
      const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
      const decodedBytes = encoded.length / 4 * 3 - padding;
      if (decodedBytes > 512 * 1024) throw new Error('Native map tile too large');
      return `data:image/png;base64,${encoded}`;
    },
    async geocoderRequest(operation, params, signal) {
      signal?.throwIfAborted();
      const query = validateQuery(operation, params);
      const result = await bridge.request(operation, query, signal);
      signal?.throwIfAborted();
      if (!result || !Number.isInteger(result.status) || result.status < 200 || result.status > 599 ||
          (result.status >= 300 && result.status < 400) || typeof result.body !== 'string' ||
          result.body.length > MAX_RESPONSE_BYTES || new TextEncoder().encode(result.body).byteLength > MAX_RESPONSE_BYTES) {
        throw new Error('Invalid native geocoding response');
      }
      return new Response(result.status === 204 || result.status === 205 ? null : result.body, {
        status: result.status,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    },
  };
}
