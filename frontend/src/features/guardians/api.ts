import type { components } from '@/shared/api/generated';
import { typedClient } from '@/shared/api/typedClient';
import { invalidResponse, readArray, readId, readNullableText, readRecord, readText, readTimestamp, requireUnique } from '@/shared/api/responseValidation';

type Schemas = components['schemas'];
export type GuardianCheckIn = Schemas['SharedCheckIn'];
export type GuardianPairing = Required<Schemas['Pairing']>;
export type GuardianInvitation = Schemas['Invitation'];

function checkIn(value: unknown): GuardianCheckIn {
    const data = readRecord(value);
    return { park_name: readText(data.park_name), checked_in_at: readTimestamp(data.checked_in_at) };
}

function pairing(value: unknown): GuardianPairing {
    const data = readRecord(value);
    const status = data.status;
    if (status !== 'invited' && status !== 'pending' && status !== 'linked') invalidResponse();
    const requestId = readNullableText(data.request_id ?? null);
    const guardianId = data.guardian_id == null ? null : readId(data.guardian_id);
    const skaterId = readId(data.skater_id);
    if (guardianId === skaterId || (guardianId !== null && status !== 'linked') ||
        (requestId !== null && (status !== 'pending' || !/^[A-Za-z0-9_-]{24}$/.test(requestId))) ||
        (data.check_in != null && status !== 'linked')) invalidResponse();
    return {
        skater_id: skaterId, status, username: readNullableText(data.username ?? null),
        request_id: requestId, guardian_id: guardianId,
        expires_at: data.expires_at == null ? null : readTimestamp(data.expires_at),
        check_in: data.check_in == null ? null : checkIn(data.check_in),
    };
}
export async function getGuardianPairings(accountId: number, isYouth: boolean, signal?: AbortSignal): Promise<GuardianPairing[]> {
    const items = requireUnique(readArray((await typedClient.GET('/guardians', { signal, cache: 'no-store' })).data).map(pairing), item => item.skater_id);
    if (isYouth) {
        if (items.length > 1 || items.some(item => item.skater_id !== accountId)) invalidResponse();
    } else if (items.some(item => item.skater_id === accountId || item.guardian_id !== null || item.request_id !== null || item.status === 'invited')) {
        invalidResponse();
    }
    return items;
}
export async function createGuardianInvite(): Promise<GuardianInvitation> {
    const data = readRecord((await typedClient.POST('/guardians/invite')).data);
    const code = readText(data.code);
    if (!/^[A-Za-z0-9_-]{24}$/.test(code)) invalidResponse();
    return { code, expires_at: readTimestamp(data.expires_at) };
}
export async function claimGuardianInvite(code: string, accountId: number): Promise<GuardianPairing> {
    const result = pairing((await typedClient.POST('/guardians/claim', { body: { code } })).data);
    if (result.status !== 'pending' || result.skater_id === accountId || result.request_id !== null || result.guardian_id !== null) invalidResponse();
    return result;
}
export async function confirmGuardian(code: string, username: string, accountId: number): Promise<GuardianPairing> {
    const result = pairing((await typedClient.POST('/guardians/confirm', { body: { code, username } })).data);
    if (result.status !== 'linked' || result.skater_id !== accountId || result.username?.toLowerCase() !== username.toLowerCase()) invalidResponse();
    return result;
}
export async function removeGuardianPairing(skaterId: number): Promise<void> {
    await typedClient.DELETE('/guardians/{skater_id}', { params: { path: { skater_id: skaterId } } });
}
export async function shareGuardianCheckIn(check_in_id: number, guardian_id: number): Promise<GuardianCheckIn> {
    return checkIn((await typedClient.POST('/guardians/check-in', { body: { check_in_id, guardian_id } })).data);
}
