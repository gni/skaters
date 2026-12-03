import type { FreeRide, FreeRideCreate, FreeRidePage, FreeRideSummary } from '@/shared/api/contracts';
import { typedClient } from '@/shared/api/typedClient';
import { invalidResponse, readArray, readCount, readCursor, readFinite, readId, readNullableText, readRecord, readTimestamp, requireUnique } from '@/shared/api/responseValidation';
import { MAX_RIDE_TIMESTAMP_MS, MAX_TRACK_POINTS } from '@/shared/utils/rideLimits';

function validateSummary(value: unknown, accountId: number): FreeRideSummary {
    const data = readRecord(value);
    const userId = readId(data.user_id);
    const start = readTimestamp(data.start_time);
    const end = readTimestamp(data.end_time);
    if (userId !== accountId || Date.parse(end) <= Date.parse(start)) invalidResponse();
    return {
        id: readId(data.id), user_id: userId,
        title: readNullableText(data.title ?? null),
        start_time: start, end_time: end,
        duration_seconds: readCount(data.duration_seconds),
        distance_meters: readFinite(data.distance_meters, 0),
        average_speed_kmh: readFinite(data.average_speed_kmh, 0),
    };
}

function validateRide(value: unknown, accountId: number, rideId?: number): FreeRide {
    const data = readRecord(value);
    const summary = validateSummary(data, accountId);
    if (rideId !== undefined && summary.id !== rideId) invalidResponse();
    const points = readArray(data.path_data, MAX_TRACK_POINTS);
    if (points.length < 2) invalidResponse();
    const start = Date.parse(summary.start_time) - 15_000;
    const end = Date.parse(summary.end_time) + 15_000;
    let previous = -1;
    const path = points.map((value): [number, number, number] => {
        const point = readArray(value, 3);
        if (point.length !== 3) invalidResponse();
        const latitude = readFinite(point[0], -90, 90);
        const longitude = readFinite(point[1], -180, 180);
        const timestamp = readCount(point[2]);
        if (timestamp > MAX_RIDE_TIMESTAMP_MS || timestamp <= previous || timestamp < start || timestamp > end) invalidResponse();
        previous = timestamp;
        return [latitude, longitude, timestamp];
    });
    return { ...summary, path_data: path };
}

export async function saveFreeRide(rideData: FreeRideCreate, accountId: number): Promise<FreeRide> {
    const { data } = await typedClient.POST('/rides', { body: rideData });
    const response = readRecord(data);
    if ('client_ride_id' in response && response.client_ride_id !== (rideData.client_ride_id ?? null)) invalidResponse();
    return validateRide(response, accountId);
}

export async function getUserRides(accountId: number, before?: string, signal?: AbortSignal): Promise<FreeRidePage> {
    const { data } = await typedClient.GET('/rides', { params: { query: { before } }, signal });
    const page = readRecord(data);
    return {
        items: requireUnique(readArray(page.items, 20).map(item => validateSummary(item, accountId)), item => item.id),
        next_before: readCursor(page.next_before, before),
    };
}

export async function renameSavedRide(id: number, accountId: number, title: string | null): Promise<FreeRideSummary> {
    const { data } = await typedClient.PATCH('/rides/{ride_id}', { params: { path: { ride_id: id } }, body: { title }, cache: 'no-store' });
    const summary = validateSummary(data, accountId);
    if (summary.id !== id || summary.title !== (title?.trim() || null)) invalidResponse();
    return summary;
}

export async function deleteSavedRide(id: number): Promise<void> {
    const { response } = await typedClient.DELETE('/rides/{ride_id}', { params: { path: { ride_id: id } }, cache: 'no-store' });
    if (response.status !== 204) invalidResponse();
}

export async function getUserRide(id: number, accountId: number, signal?: AbortSignal): Promise<FreeRide> {
    const { data } = await typedClient.GET('/rides/{ride_id}', { params: { path: { ride_id: id } }, signal });
    return validateRide(data, accountId, id);
}
