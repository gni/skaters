import { config } from '@/shared/config';
import type { PlatformMapServices } from '../contracts';

export const browserMapServices: PlatformMapServices = {
  getTileUrl: () => config.mapTileUrl,
  geocoderRequest(operation, params, signal) {
    if (operation !== 'search' && operation !== 'reverse') {
      throw new Error('Unsupported geocoding operation');
    }
    return fetch(`${config.geocoderBase}/${operation}?${params}`, {
      method: 'GET',
      signal,
      credentials: 'omit',
      headers: { Accept: 'application/json' },
    });
  },
};
