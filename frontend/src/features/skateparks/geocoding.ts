import { platformMapServices } from '@/shared/platform';

export interface NominatimResult {
  place_id: number;
  lat: string;
  lon: string;
  display_name: string;
}

function isResult(item: unknown): item is NominatimResult {
  if (item === null || typeof item !== 'object') return false;
  const result = item as Record<string, unknown>;
  return typeof result.place_id === 'number' && Number.isSafeInteger(result.place_id) && result.place_id > 0
    && typeof result.display_name === 'string' && result.display_name.trim().length > 0
    && typeof result.lat === 'string' && typeof result.lon === 'string'
    && result.lat.trim() !== '' && result.lon.trim() !== ''
    && Math.abs(Number(result.lat)) <= 90 && Math.abs(Number(result.lon)) <= 180;
}

export async function searchAddresses(query: string, signal?: AbortSignal): Promise<NominatimResult[]> {
  const params = new URLSearchParams({ format: 'json', q: query });
  const response = await platformMapServices.geocoderRequest('search', params, signal);
  if (!response.ok) throw new Error('Address search failed');
  const data: unknown = await response.json();
  if (!Array.isArray(data) || data.length > 50) throw new Error('Invalid address response');
  return data.filter(isResult);
}

export interface ParkAddress {
  displayName: string;
  locality: string;
}

export async function reverseParkAddress(latitude: number, longitude: number, signal?: AbortSignal): Promise<ParkAddress | null> {
  const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', lat: String(latitude), lon: String(longitude) });
  const response = await platformMapServices.geocoderRequest('reverse', params, signal);
  if (!response.ok) return null;
  const data: unknown = await response.json();
  if (data === null || typeof data !== 'object' || !('display_name' in data)) return null;
  const displayName = typeof data.display_name === 'string' ? data.display_name.trim() : '';
  if (!displayName) return null;
  const raw = 'address' in data ? data.address : null;
  const address = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const field = (key: string) => typeof address[key] === 'string' ? String(address[key]).trim() : '';
  const city = field('city') || field('town') || field('village') || field('municipality') || field('hamlet');
  const district = field('city_district') || field('borough');
  const locality = [city, district].filter((value, index, values) => value && values.indexOf(value) === index).join(' · ');
  return { displayName, locality };
}

export async function reverseAddress(latitude: number, longitude: number, signal?: AbortSignal): Promise<string> {
  return (await reverseParkAddress(latitude, longitude, signal))?.displayName ?? '';
}
