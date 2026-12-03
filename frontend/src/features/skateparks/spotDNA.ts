import type { OfficialParkAttributes } from './officialParkAttributes';

export const GROUND_TYPES = ['glass', 'smooth', 'rough', 'crusty'] as const;
export const OBSTACLE_TYPES = ['bowl', 'mini-ramp', 'flatbar', 'ledges', 'hubba', 'manny-pad', 'stairs', 'bank', 'diy'] as const;
export const ESSENTIAL_TYPES = ['indoor', 'hasLights', 'water', 'shade'] as const;
export const ACCESS_TYPES = ['free', 'paid'] as const;

export type GroundQuality = typeof GROUND_TYPES[number];
export type Obstacle = typeof OBSTACLE_TYPES[number];
export type Essential = typeof ESSENTIAL_TYPES[number];
export type ParkAccess = typeof ACCESS_TYPES[number];

export type SpotDNA = {
  ground?: GroundQuality;
  obstacles?: Obstacle[];
  indoor?: boolean;
  hasLights?: boolean;
  water?: boolean;
  shade?: boolean;
  access?: ParkAccess;
};

export function validateSpotDNA(value: unknown): SpotDNA {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const result: SpotDNA = {};
  if (GROUND_TYPES.some(item => item === source.ground)) result.ground = source.ground as GroundQuality;
  if (Array.isArray(source.obstacles)) {
    const obstacles = OBSTACLE_TYPES.filter(item => (source.obstacles as unknown[]).includes(item));
    if (obstacles.length) result.obstacles = obstacles;
  }
  for (const key of ESSENTIAL_TYPES) {
    const entry = source[key];
    if (typeof entry === 'boolean') result[key] = entry;
  }
  if (ACCESS_TYPES.some(item => item === source.access)) result.access = source.access as ParkAccess;
  return result;
}

export function hasSpotDNA(value: SpotDNA): boolean {
  return Object.keys(validateSpotDNA(value)).length > 0;
}

export type IntentFilter = 'lit' | 'indoor' | 'outdoor' | 'covered' | 'concrete' | 'asphalt' | 'large' | 'open-access' | 'toilets' | 'showers' | 'accessible' | 'transport' | 'smooth' | 'transition' | 'street' | 'diy' | 'saved' | 'skated';
export const INTENT_FILTER_GROUPS = [
  { id: 'environment', filters: ['lit', 'indoor', 'outdoor', 'covered'] },
  { id: 'surface', filters: ['concrete', 'asphalt', 'smooth', 'large'] },
  { id: 'style', filters: ['transition', 'street', 'diy'] },
  { id: 'facilities', filters: ['open-access', 'toilets', 'showers', 'accessible', 'transport'] },
  { id: 'personal', filters: ['saved', 'skated'] },
] as const satisfies readonly { id: string; filters: readonly IntentFilter[] }[];
export const INTENT_FILTERS: readonly IntentFilter[] = INTENT_FILTER_GROUPS.flatMap(group => [...group.filters]);
export const LARGE_PARK_MIN_M2 = 1000;

// Alternative environments and materials are OR conditions.
// Independent characteristics remain AND conditions.
const INTENT_ALTERNATIVES: readonly (readonly IntentFilter[])[] = [
  ['indoor', 'outdoor', 'covered'],
  ['concrete', 'asphalt'],
];

export function matchesIntentSelection(matched: ReadonlySet<IntentFilter>, active: readonly IntentFilter[]): boolean {
  return active.every(filter => {
    const alternatives = INTENT_ALTERNATIVES.find(group => group.includes(filter));
    return alternatives
      ? alternatives.some(option => active.includes(option) && matched.has(option))
      : matched.has(filter);
  });
}

// Count an individual option against the other selected requirements,
// excluding alternatives in its own group.
export function intentOptionSelection(filter: IntentFilter, active: readonly IntentFilter[]): IntentFilter[] {
  const alternatives = INTENT_ALTERNATIVES.find(group => group.includes(filter));
  return [...active.filter(option => option !== filter && !alternatives?.includes(option)), filter];
}

export function matchesIntent(filter: IntentFilter, dna: SpotDNA, marks?: { saved: boolean; skatedOn: string | null }, official?: OfficialParkAttributes | null): boolean {
  switch (filter) {
    case 'lit': return (dna.hasLights ?? official?.lighting) === true;
    case 'indoor': return dna.indoor ?? (official?.environment === 'indoor');
    case 'outdoor': return dna.indoor !== true && official?.environment === 'outdoor';
    case 'covered': return dna.indoor !== true && official?.environment === 'covered-outdoor';
    case 'concrete': return official?.ground_material === 'concrete';
    case 'asphalt': return official?.ground_material === 'asphalt';
    case 'large': return (official?.surface_m2 ?? 0) >= LARGE_PARK_MIN_M2;
    case 'open-access': return official?.open_access === true;
    case 'toilets': return official?.toilets === true;
    case 'showers': return official?.showers === true;
    case 'accessible': return official?.accessible_play_area === true;
    case 'transport': return official?.public_transport === true;
    case 'smooth': return dna.ground === 'glass' || dna.ground === 'smooth';
    case 'transition': return dna.obstacles?.some(item => item === 'bowl' || item === 'mini-ramp') ?? false;
    case 'street': return dna.obstacles?.some(item => ['flatbar', 'ledges', 'hubba', 'manny-pad', 'stairs'].includes(item)) ?? false;
    case 'diy': return dna.obstacles?.includes('diy') ?? false;
    case 'saved': return marks?.saved === true;
    case 'skated': return Boolean(marks?.skatedOn);
  }
}
