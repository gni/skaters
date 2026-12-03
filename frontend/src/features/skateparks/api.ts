import { readNextCursor } from '@/shared/api/client';
import type { LogbookEntry, Skatepark, SkateparkCreate, ParkBounds, CheckInData } from '@/shared/api/contracts';
import type { components } from '@/shared/api/generated';
import { requireData, typedClient } from '@/shared/api/typedClient';
import { validateRoute } from '@/shared/api/routeValidation';
import { validatePark, validateParks } from '@/shared/api/parkValidation';
import { invalidResponse, readArray, readCursor, readFinite, readId, readRecord, readText, readTimestamp, requireUnique } from '@/shared/api/responseValidation';

export type RegionalParkCluster = components['schemas']['RegionalParkCluster'];

export async function getRegionalParkClusters(bounds: ParkBounds, zoom: number, signal?: AbortSignal): Promise<RegionalParkCluster[]> {
    const { data } = await typedClient.GET('/skateparks/clusters', { params: { query: { ...bounds, zoom } }, signal });
    const clusters = requireUnique(readArray(data, 256).map(value => {
        const row = readRecord(value);
        const id = readText(row.id);
        if (!/^[0-9]+(?:\.[0-9]+)?\:[0-9]+\:[0-9]+$/.test(id) || id.length > 64) invalidResponse();
        return { id, latitude: readFinite(row.latitude, -90, 90), longitude: readFinite(row.longitude, -180, 180), count: readId(row.count) };
    }), cluster => cluster.id);
    if (clusters.some(cluster => cluster.latitude < bounds.south - 1e-8 || cluster.latitude > bounds.north + 1e-8 || (bounds.west <= bounds.east ? cluster.longitude < bounds.west - 1e-8 || cluster.longitude > bounds.east + 1e-8 : cluster.longitude < bounds.west - 1e-8 && cluster.longitude > bounds.east + 1e-8))) invalidResponse();
    return clusters;
}

export type ParkActivity = components['schemas']['ParkActivity'];
export async function getParkActivity(parkIds: readonly number[], signal?: AbortSignal): Promise<ParkActivity> {
    if (parkIds.length === 0) return { visit_counts: {}, favorite_ids: [] };
    if (parkIds.length > 100) throw new Error('Too many park IDs');
    const data = readRecord((await typedClient.GET('/users/me/park-activity', { params: { query: { park_id: [...parkIds] } }, signal })).data);
    const requested = new Set(parkIds);
    const counts: Record<string, number> = {};
    for (const [key, count] of Object.entries(readRecord(data.visit_counts))) {
        if (!/^[1-9]\d*$/.test(key) || !requested.has(readId(Number(key)))) invalidResponse();
        counts[key] = readId(count);
    }
    const favorites = requireUnique(readArray(data.favorite_ids, requested.size).map(readId), id => id);
    if (favorites.some(id => !requested.has(id))) invalidResponse();
    return { visit_counts: counts, favorite_ids: favorites };
}
export type LogbookCursor = string;
export async function getLogbook(before?: LogbookCursor, signal?: AbortSignal): Promise<{ items: LogbookEntry[]; nextBefore: LogbookCursor | null }> {
    const { data, response } = await typedClient.GET('/users/me/logbook', { params: { query: { before } }, signal });
    const items = requireUnique(readArray(data, 50).map(value => {
        const row = readRecord(value);
        const first = readTimestamp(row.first_visit);
        const last = readTimestamp(row.last_visit);
        if (Date.parse(last) < Date.parse(first)) invalidResponse();
        return { park: validatePark(row.park), first_visit: first, last_visit: last, total_visits: readId(row.total_visits) };
    }), item => item.park.id);
    return { items, nextBefore: readNextCursor(response, 'X-Skaters-Next-Before', before) };
}
export async function getMySubmissions(before?: string, signal?: AbortSignal): Promise<{ items: Skatepark[]; nextBefore: string | null }> {
    const { data, response } = await typedClient.GET('/skateparks/my-submissions', { params: { query: { before } }, signal, cache: 'no-store' });
    return { items: validateParks(data, 50), nextBefore: readNextCursor(response, 'X-Skaters-Next-Before', before) };
}

export async function getFavoriteParks(after?: string, signal?: AbortSignal): Promise<{ items: Skatepark[]; nextAfter: string | null }> {
    const { data, response } = await typedClient.GET('/users/me/favorite-parks', { params: { query: { after } }, signal });
    return { items: validateParks(data, 50, 'verified'), nextAfter: readNextCursor(response, 'X-Skaters-Next-After', after) };
}
export async function saveFavoritePark(parkId: number): Promise<Skatepark> {
    return validatePark((await typedClient.PUT('/users/me/favorite-parks/{park_id}', { params: { path: { park_id: parkId } } })).data, 'verified', parkId);
}
export async function removeFavoritePark(parkId: number): Promise<void> {
    await typedClient.DELETE('/users/me/favorite-parks/{park_id}', { params: { path: { park_id: parkId } } });
}
export async function getParkCountries(signal?: AbortSignal): Promise<string[]> {
    return requireUnique(readArray((await typedClient.GET('/skateparks/countries', { signal })).data, 676).map(value => {
        const code = readText(value);
        if (!/^[A-Z]{2}$/.test(code)) invalidResponse();
        return code;
    }), code => code);
}
export async function searchSkateparks(query: string, signal?: AbortSignal): Promise<Skatepark[]> {
    const q = query.trim();
    if (q.length < 2 || q.length > 200) throw new Error('Invalid skatepark search');
    const { data } = await typedClient.GET('/skateparks/search', { params: { query: { q, limit: 20 } }, signal, cache: 'no-store' });
    return validateParks(data, 20, 'verified');
}

export async function getSkatepark(parkId: number, signal?: AbortSignal): Promise<Skatepark> {
    if (!Number.isInteger(parkId) || parkId <= 0 || parkId > 2147483647) throw new Error('Invalid skatepark ID');
    const { data } = await typedClient.GET('/skateparks/{park_id}', { params: { path: { park_id: String(parkId) } }, signal, cache: 'no-cache' });
    return validatePark(data, 'verified', parkId);
}

export async function getSkateparks(bounds: ParkBounds, signal?: AbortSignal, countryCode?: string): Promise<Skatepark[]> {
    const parks = validateParks((await typedClient.GET('/skateparks/', { params: { query: { ...bounds, limit: 500, country_code: countryCode } }, signal })).data, 500, 'verified');
    if (parks.some(park => park.latitude < bounds.south || park.latitude > bounds.north ||
        (bounds.west <= bounds.east ? park.longitude < bounds.west || park.longitude > bounds.east : park.longitude < bounds.west && park.longitude > bounds.east) ||
        (countryCode !== undefined && park.country_code !== countryCode))) invalidResponse();
    return parks;
}
export async function addSkatepark({ name, latitude, longitude, country_code }: SkateparkCreate): Promise<Skatepark> {
    return validatePark((await typedClient.POST('/skateparks/', { body: { name, latitude, longitude, country_code, website_url: '' } })).data, 'pending');
}
export type OwnedCheckIn = components['schemas']['CheckIn'];

function readCheckInUuid(value: unknown): string {
    const identity = readText(value);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(identity)) invalidResponse();
    return identity;
}

function validateCheckIn(value: unknown, parkId: number): OwnedCheckIn {
    const data = readRecord(value);
    if (readId(data.skatepark_id) !== parkId) invalidResponse();
    return { id: readId(data.id), stable_id: readCheckInUuid(data.stable_id), skatepark_id: parkId, timestamp: readTimestamp(data.timestamp) };
}

export async function checkInToPark(parkId: number, { latitude, longitude, accuracy }: CheckInData): Promise<OwnedCheckIn> {
    return validateCheckIn((await typedClient.POST('/skateparks/{park_id}/checkin', { params: { path: { park_id: parkId } }, body: { latitude, longitude, accuracy }, cache: 'no-store' })).data, parkId);
}

export async function getCheckInHistory(parkId: number, before?: string, signal?: AbortSignal): Promise<{ items: OwnedCheckIn[]; nextBefore: string | null }> {
    const { data } = await typedClient.GET('/skateparks/{park_id}/checkins', { params: { path: { park_id: parkId }, query: { limit: 20, before } }, signal, cache: 'no-store' });
    const page = readRecord(data);
    const items = requireUnique(readArray(page.items, 20).map(value => validateCheckIn(value, parkId)), visit => visit.stable_id);
    requireUnique(items, visit => visit.id);
    return { items, nextBefore: readCursor(page.next_before ?? null, before) };
}

export async function removeCheckIn(identity: string): Promise<void> {
    const { response } = await typedClient.DELETE('/skateparks/checkins/{check_in_uuid}', { params: { path: { check_in_uuid: readCheckInUuid(identity) } }, cache: 'no-store' });
    if (response.status !== 204) invalidResponse();
}
export type ParkCorrectionCreate = components['schemas']['ParkCorrectionCreate'];

export async function submitParkCorrection(parkId: number, body: ParkCorrectionCreate): Promise<void> {
    await typedClient.POST('/skateparks/{park_id}/corrections', {
        params: { path: { park_id: parkId } }, body, cache: 'no-store',
    });
}

export type ParkConditionCreate = components['schemas']['ParkConditionCreate'];
export type ParkConditionSummary = components['schemas']['ParkConditionSummary'];
export type ParkConditions = components['schemas']['ParkConditions'];

function validateConditions(value: unknown, parkId: number): ParkConditions {
    const data = readRecord(value);
    if (readId(data.park_id) !== parkId) invalidResponse();
    const conditions = requireUnique(readArray(data.conditions, 10).map((value): ParkConditionSummary => {
        const row = readRecord(value);
        const category = row.category;
        const observation = row.observation;
        const observedAt = readTimestamp(row.observed_at);
        const expiry = readTimestamp(row.next_expiry_at);
        if (Date.parse(expiry) <= Date.parse(observedAt)) invalidResponse();
        const common = { observed_at: observedAt, next_expiry_at: expiry, report_count: readId(row.report_count) };
        if (category === 'surface' && (observation === 'dry' || observation === 'damp' || observation === 'wet')) return { ...common, category, observation };
        if (category === 'attendance' && (observation === 'quiet' || observation === 'moderate' || observation === 'busy')) return { ...common, category, observation };
        if (category === 'equipment' && (observation === 'no-visible-damage' || observation === 'damaged')) return { ...common, category, observation };
        if (category === 'access' && (observation === 'open' || observation === 'closed')) return { ...common, category, observation };
        return invalidResponse();
    }), item => `${item.category}:${item.observation}`);
    return { park_id: parkId, conditions };
}

export async function getParkConditions(parkId: number, signal?: AbortSignal): Promise<ParkConditions> {
    return validateConditions((await typedClient.GET('/skateparks/{park_id}/conditions', {
        params: { path: { park_id: parkId } }, signal, cache: 'no-store',
    })).data, parkId);
}

export async function reportParkConditions(parkId: number, body: ParkConditionCreate): Promise<ParkConditions> {
    return validateConditions((await typedClient.POST('/skateparks/{park_id}/conditions', {
        params: { path: { park_id: parkId } }, body,
    })).data, parkId);
}

export type ParkRouteMode = components['schemas']['ParkRouteRequest']['mode'];
export type ParkRoute = components['schemas']['ParkRoute'];
export async function getParkRoute(parkId: number, mode: ParkRouteMode, [latitude, longitude]: [number, number], signal: AbortSignal): Promise<ParkRoute> {
    const data = requireData((await typedClient.POST('/skateparks/{park_id}/route', { params: { path: { park_id: parkId } }, body: { latitude, longitude, mode }, signal })).data);
    return validateRoute(data);
}
