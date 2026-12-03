import type { Skatepark } from './contracts';
import { invalidResponse, readArray, readFinite, readId, readNullableText, readRecord, readText, requireUnique } from './responseValidation';

export type OfficialParkAttributes = NonNullable<Skatepark['official_attributes']>;

/** Optional imported metadata is advisory. Unknown fields must not become positive claims. */
export function validateOfficialAttributes(value: unknown): OfficialParkAttributes | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.source !== 'data-es') return null;
  const result: OfficialParkAttributes = { source: 'data-es' };
  for (const field of ['lighting', 'open_access', 'toilets', 'showers', 'accessible_play_area', 'public_transport', 'installation_out_of_service'] as const) {
    const entry = raw[field];
    if (typeof entry === 'boolean') result[field] = entry;
  }
  const environment = raw.environment;
  if (environment === 'indoor' || environment === 'outdoor' || environment === 'covered-outdoor' || environment === 'retractable') result.environment = environment;
  const material = raw.ground_material;
  if (material === 'concrete' || material === 'asphalt' || material === 'wood' || material === 'metal' || material === 'synthetic' || material === 'natural' || material === 'parquet' || material === 'stabilized' || material === 'other') result.ground_material = material;
  for (const [field, maximum] of [['surface_m2', 100000], ['length_m', 1000], ['width_m', 1000]] as const) {
    const entry = raw[field];
    if (typeof entry === 'number' && Number.isFinite(entry) && entry > 0 && entry <= maximum) result[field] = entry;
  }
  for (const field of ['opened_year', 'renovated_year'] as const) {
    const entry = raw[field];
    if (typeof entry === 'number' && Number.isInteger(entry) && entry >= 1800 && entry <= 2100) result[field] = entry;
  }
  const updated = raw.source_updated_on;
  if (typeof updated === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(updated)) {
    const date = new Date(`${updated}T00:00:00Z`);
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === updated) result.source_updated_on = updated;
  }
  return result;
}

export function validatePark(value: unknown, expectedStatus?: Skatepark['status'], expectedId?: number): Skatepark {
  const park = readRecord(value);
  const id = readId(park.id);
  const name = readText(park.name);
  const status = park.status;
  const country = readNullableText(park.country_code);
  if (!name.trim() || name.length > 256 || /[\u0000-\u001f\u007f-\u009f]/.test(name) ||
      (country !== null && !/^[A-Z]{2}$/.test(country)) ||
      (status !== 'verified' && status !== 'pending') ||
      (expectedStatus !== undefined && status !== expectedStatus) ||
      (expectedId !== undefined && id !== expectedId)) invalidResponse();
  const listingState = park.listing_state === undefined ? 'active' : park.listing_state;
  if (listingState !== 'active' && listingState !== 'closed' && listingState !== 'duplicate') invalidResponse();
  return {
    id, name, status, country_code: country,
    listing_state: listingState,
    latitude: readFinite(park.latitude, -90, 90),
    longitude: readFinite(park.longitude, -180, 180),
    data_es_id: readNullableText(park.data_es_id ?? null),
    official_attributes: validateOfficialAttributes(park.official_attributes),
  };
}

export function validateParks(value: unknown, maximum: number, status?: Skatepark['status']): Skatepark[] {
  return requireUnique(readArray(value, maximum).map(item => validatePark(item, status)), park => park.id);
}
