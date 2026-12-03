import type { Skatepark } from '@/shared/api/contracts';
import { validateParks } from '@/shared/api/parkValidation';
import snapshot from './datasets/skateparks.json';

// The demo's directory is exclusively the exported public database snapshot.
export const parks = validateParks(snapshot, snapshot.length, 'verified');
if (!parks.length || parks.some(park => park.listing_state !== 'active')) {
  throw new Error('The demo requires a non-empty active public skatepark export');
}

export const parkCountries = [...new Set(parks.flatMap(park => park.country_code ? [park.country_code] : []))].sort();

// Select real directory entries near the fictional Paris activity. Never interpret
// old fixture IDs as database IDs, or associate activity with a distant park.
const selected = new Set<number>();
export const sampleParks = [[48.87703, 2.36576], [48.85636, 2.38839], [48.90004, 2.36527]].map(([latitude, longitude]) => {
  const distance = (park: Skatepark) => Math.hypot(park.latitude - latitude, (park.longitude - longitude) * Math.cos(latitude * Math.PI / 180));
  const park = parks.filter(item => item.country_code === 'FR' && !selected.has(item.id) && distance(item) < 0.02)
    .sort((a, b) => distance(a) - distance(b) || a.id - b.id)[0];
  if (park) selected.add(park.id);
  return park as Skatepark | undefined;
});

export function searchParks(term: string): Skatepark[] {
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
  const needle = normalize(term);
  if (needle.length < 2) return [];
  return parks.filter(park => normalize(park.name).includes(needle)).slice(0, 20);
}

export function clusterParks(matches: readonly Skatepark[], zoom: number) {
  let size = 360 / 2 ** (Math.max(0, Math.min(8, Math.floor(Number.isFinite(zoom) ? zoom : 0))) + 3);
  // Match the existing client contract: geographic grid, stable numeric IDs,
  // bounded cluster count and centroids calculated only from visible parks.
  for (;;) {
    const cells = new Map<string, { id: string; latitude: number; longitude: number; count: number }>();
    for (const park of matches) {
      const id = `${size}:${Math.floor((park.latitude + 90) / size)}:${Math.floor((park.longitude + 180) / size)}`;
      const cell = cells.get(id);
      if (cell) {
        cell.latitude += park.latitude;
        cell.longitude += park.longitude;
        cell.count++;
      } else cells.set(id, { id, latitude: park.latitude, longitude: park.longitude, count: 1 });
    }
    if (cells.size <= 256) return [...cells.values()].map(cell => ({ ...cell, latitude: cell.latitude / cell.count, longitude: cell.longitude / cell.count }));
    size *= 2;
  }
}
