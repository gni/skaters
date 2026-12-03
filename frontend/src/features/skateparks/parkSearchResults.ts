import type { Skatepark } from '@/shared/api/contracts';

/** Prefer current server results, then supplement them with cached local matches. */
export function mergeParkSearchResults(remote: readonly Skatepark[], local: readonly Skatepark[]): Skatepark[] {
  const parks = new Map<number, Skatepark>();
  for (const park of [...remote, ...local]) {
    if (park.status === 'verified' && !parks.has(park.id)) parks.set(park.id, park);
    if (parks.size >= 20) break;
  }
  return [...parks.values()];
}
