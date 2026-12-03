import { readNextCursor } from '@/shared/api/client';
import type { Skatepark } from '@/shared/api/contracts';
import { typedClient } from '@/shared/api/typedClient';
import { validatePark, validateParks } from '@/shared/api/parkValidation';
import { invalidResponse, readArray, readBoolean, readFinite, readId, readRecord, readText, readTimestamp, requireUnique } from '@/shared/api/responseValidation';
import type { components } from '@/shared/api/generated';

export type AccountAbuseReview = components['schemas']['AccountAbuseReview'];
export type AccountAbuseDecision = components['schemas']['AccountAbuseDecision'];
export type AuditEventSummary = components['schemas']['AuditEventSummary'];

function validateAbuseReport(value: unknown): AccountAbuseReview {
    const row = readRecord(value);
    const category = row.category;
    if (category !== 'abusive_username' && category !== 'friend_request_spam') invalidResponse();
    const optionalText = (input: unknown, maximum: number): string | null => {
        if (input === null || input === undefined) return null;
        const value = readText(input);
        if (value.length > maximum || value.includes('\u0000')) invalidResponse();
        return value;
    };
    return {
        id: readId(row.id), target_id: readId(row.target_id), category,
        note: optionalText(row.note, 500), reported_username: optionalText(row.reported_username, 200),
        current_username: optionalText(row.current_username, 200),
        target_active: readBoolean(row.target_active), created_at: readTimestamp(row.created_at),
    };
}

export async function getAccountReports(before?: string, signal?: AbortSignal): Promise<{ items: AccountAbuseReview[]; nextBefore: string | null }> {
    const { data, response } = await typedClient.GET('/admin/accounts/reports', { params: { query: { before } }, signal, cache: 'no-store' });
    return { items: requireUnique(readArray(data, 50).map(validateAbuseReport), item => item.id), nextBefore: readNextCursor(response, 'X-Skaters-Next-Before', before) };
}

export async function resolveAccountReport(reportId: number, body: AccountAbuseDecision): Promise<void> {
    await typedClient.POST('/admin/accounts/reports/{report_id}/resolve', { params: { path: { report_id: reportId } }, body, cache: 'no-store' });
}

export async function getAuditEvents(before?: string, signal?: AbortSignal): Promise<{ items: AuditEventSummary[]; nextBefore: string | null }> {
    const { data, response } = await typedClient.GET('/admin/audit-events', { params: { query: { before } }, signal, cache: 'no-store' });
    const items = requireUnique(readArray(data, 50).map(value => {
        const row = readRecord(value);
        const id = readText(row.id), action = readText(row.action);
        if (!/^[0-9a-f]{32}$/.test(id) || !/^[a-z_]{1,48}$/.test(action)) invalidResponse();
        return { id, action, occurred_at: readTimestamp(row.occurred_at) };
    }), event => event.id);
    return { items, nextBefore: readNextCursor(response, 'X-Skaters-Next-Before', before) };
}

export type ParkCorrectionReview = components['schemas']['ParkCorrectionReview'];
export type ParkCorrectionDecision = components['schemas']['ParkCorrectionDecision'];

function validateCorrection(value: unknown): ParkCorrectionReview {
    const row = readRecord(value);
    const park = validatePark(row.park, 'verified');
    const category = row.category;
    if (category !== 'wrong_name' && category !== 'wrong_location' && category !== 'closed_or_demolished' && category !== 'duplicate') invalidResponse();
    const original = validatePark({ ...readRecord(row.reported_snapshot), id: park.id, status: 'verified' }, 'verified', park.id);
    const nullableText = (input: unknown, maximum: number) => {
        if (input === null || input === undefined) return null;
        const text = readText(input);
        if (text.length > maximum || text.includes('\u0000')) invalidResponse();
        return text;
    };
    const suggestedLatitude = row.suggested_latitude == null ? null : readFinite(row.suggested_latitude, -90, 90);
    const suggestedLongitude = row.suggested_longitude == null ? null : readFinite(row.suggested_longitude, -180, 180);
    if ((suggestedLatitude === null) !== (suggestedLongitude === null)) invalidResponse();
    const created = readTimestamp(row.created_at);
    const expires = readTimestamp(row.expires_at);
    if (Date.parse(expires) <= Date.parse(created)) invalidResponse();
    const changed = original.name !== park.name || original.latitude !== park.latitude || original.longitude !== park.longitude || original.country_code !== park.country_code || original.listing_state !== park.listing_state;
    return {
        id: readId(row.id), category, park, created_at: created, expires_at: expires,
        stale: readBoolean(row.stale) || changed,
        note: nullableText(row.note, 500), suggested_name: nullableText(row.suggested_name, 200),
        suggested_latitude: suggestedLatitude, suggested_longitude: suggestedLongitude,
        reported_snapshot: { name: original.name, latitude: original.latitude, longitude: original.longitude, country_code: original.country_code, listing_state: original.listing_state },
    };
}

export async function getParkCorrections(before?: string, signal?: AbortSignal): Promise<{ items: ParkCorrectionReview[]; nextBefore: string | null }> {
    const { data, response } = await typedClient.GET('/admin/skateparks/corrections', { params: { query: { before } }, signal, cache: 'no-store' });
    return { items: requireUnique(readArray(data, 50).map(validateCorrection), item => item.id), nextBefore: readNextCursor(response, 'X-Skaters-Next-Before', before) };
}

export async function resolveParkCorrection(reportId: number, body: ParkCorrectionDecision): Promise<void> {
    await typedClient.POST('/admin/skateparks/corrections/{report_id}/resolve', { params: { path: { report_id: reportId } }, body, cache: 'no-store' });
}

export async function getPendingSkateparks(before?: string, signal?: AbortSignal): Promise<{ items: Skatepark[]; nextBefore: string | null }> {
    const { data, response } = await typedClient.GET('/admin/skateparks/pending', { params: { query: { before } }, signal });
    return { items: validateParks(data, 50, 'pending'), nextBefore: readNextCursor(response, 'X-Skaters-Next-Before', before) };
}
export type ParkApprovalMetadata = components['schemas']['ParkApprovalMetadata'];

export async function approveSkatepark(parkId: number, metadata: ParkApprovalMetadata): Promise<Skatepark> {
    const { data } = await typedClient.PATCH('/admin/skateparks/{park_id}/status', { params: { path: { park_id: parkId } }, body: { status: 'verified', metadata }, cache: 'no-store' });
    return validatePark(data, 'verified', parkId);
}
export async function rejectPendingSkatepark(parkId: number): Promise<void> {
    await typedClient.DELETE('/admin/skateparks/{park_id}/pending', { params: { path: { park_id: parkId } } });
}
