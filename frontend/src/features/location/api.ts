import { API_URL, writeShare } from '@/shared/api/client';
import { typedClient } from '@/shared/api/typedClient';
import type { LocationShare } from '@/shared/api/contracts';
import { validatePublicUser } from '@/shared/api/identityValidation';
import { invalidResponse, readArray, readId, readRecord, readTimestamp, requireUnique } from '@/shared/api/responseValidation';

function validateShare(value: unknown): LocationShare {
    const share = readRecord(value);
    return { id: readId(share.id), viewer: validatePublicUser(share.viewer), expires_at: readTimestamp(share.expires_at) };
}

export async function shareLocationWithFriend(friendId: number): Promise<LocationShare> {
    const share = validateShare(await writeShare<unknown>(`${API_URL}/location/share/${friendId}`, 'POST'));
    if (share.viewer.id !== friendId) invalidResponse();
    return share;
}
export async function getViewers(accountId: number, signal?: AbortSignal): Promise<LocationShare[]> {
    const shares = readArray((await typedClient.GET('/location/viewers', { signal, cache: 'no-store' })).data).map(validateShare);
    if (shares.some(share => share.viewer.id === accountId)) invalidResponse();
    requireUnique(shares, share => share.id);
    return requireUnique(shares, share => share.viewer.id);
}
export async function revokeLocationShare(viewerId: number): Promise<void> {
    await typedClient.DELETE('/location/share/{viewer_id}', { params: { path: { viewer_id: viewerId } } });
}
