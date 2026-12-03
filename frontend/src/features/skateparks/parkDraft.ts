import { hasSpotDNA, validateSpotDNA, type SpotDNA } from './spotDNA';

export type ParkDraft = {
  dna?: SpotDNA;
  name: string;
  country: string;
  coords: { lat: number; lng: number } | null;
};

const emptyDraft = (): ParkDraft => ({ name: '', country: '', coords: null, dna: {} });
const storageKey = (userId: number) => `skaters:park-draft:v1:${userId}`;

export function readParkDraft(userId: number | undefined): ParkDraft {
  if (userId === undefined) return emptyDraft();
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return emptyDraft();
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object') return emptyDraft();
    const coords = value.coords;
    return {
      dna: validateSpotDNA(value.dna),
      name: typeof value.name === 'string' ? value.name.slice(0, 200) : '',
      country: typeof value.country === 'string' && /^[A-Z]{2}$/.test(value.country) ? value.country : '',
      coords: coords && typeof coords.lat === 'number' && typeof coords.lng === 'number' && Number.isFinite(coords.lat) && Number.isFinite(coords.lng) && Math.abs(coords.lat) <= 90 && Math.abs(coords.lng) <= 180 ? { lat: coords.lat, lng: coords.lng } : null,
    };
  } catch {
    return emptyDraft();
  }
}

export function saveParkDraft(userId: number | undefined, draft: ParkDraft): boolean {
  if (userId === undefined) return false;
  try {
    const key = storageKey(userId);
    const dna = validateSpotDNA(draft.dna);
    if (!draft.name && !draft.country && !draft.coords && !hasSpotDNA(dna)) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ ...draft, dna }));
    return true;
  } catch {
    return false;
  }
}
