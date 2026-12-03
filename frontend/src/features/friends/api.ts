import { readNextCursor } from '@/shared/api/client';
import type { components } from '@/shared/api/generated';
import type { Friendship, FriendsResponse } from '@/shared/api/contracts';
import { requireData, typedClient } from '@/shared/api/typedClient';
import { validatePublicUser } from '@/shared/api/identityValidation';
import { invalidResponse, readArray, readId, readNullableText, readRecord, requireUnique } from '@/shared/api/responseValidation';

function validateFriendships(value: unknown, status: 'pending' | 'accepted'): Friendship[] {
    return readArray(value, 50).map(item => {
        const row = readRecord(item);
        if (row.status !== status) invalidResponse();
        return { id: readId(row.id), friend: validatePublicUser(row.friend), status };
    });
}

function validateFriends(value: unknown): FriendsResponse {
    const data = readRecord(value);
    const result = {
        accepted: validateFriendships(data.accepted, 'accepted'),
        pending_incoming: validateFriendships(data.pending_incoming, 'pending'),
        pending_outgoing: validateFriendships(data.pending_outgoing, 'pending'),
    };
    const all = [...result.accepted, ...result.pending_incoming, ...result.pending_outgoing];
    if (all.length > 50) invalidResponse();
    requireUnique(all, item => item.id);
    requireUnique(all, item => item.friend.id);
    return result;
}

export async function getFriendsPage(accountId: number, after?: string, signal?: AbortSignal): Promise<{ items: FriendsResponse; nextAfter: string | null }> {
    const { data, response } = await typedClient.GET('/friends/', { params: { query: { after } }, signal });
    const items = validateFriends(data);
    if ([...items.accepted, ...items.pending_incoming, ...items.pending_outgoing].some(item => item.friend.id === accountId)) invalidResponse();
    return { items, nextAfter: readNextCursor(response, 'X-Skaters-Next-After', after) };
}
export async function sendFriendRequest(username: string) {
    return requireData((await typedClient.POST('/friends/request', { body: { username } })).data);
}
export async function acceptFriendRequest(requestId: number, friendId: number): Promise<Friendship> {
    const row = readRecord((await typedClient.PUT('/friends/accept/{request_id}', { params: { path: { request_id: requestId } } })).data);
    const friend = validatePublicUser(row.friend);
    if (readId(row.id) !== requestId || row.status !== 'accepted' || friend.id !== friendId) invalidResponse();
    return { id: requestId, status: 'accepted', friend };
}
export async function declineFriendRequest(requestId: number): Promise<void> {
    await typedClient.DELETE('/friends/request/{request_id}', { params: { path: { request_id: requestId } } });
}
export async function cancelFriendRequest(requestId: number): Promise<void> {
    await typedClient.DELETE('/friends/request/{request_id}/cancel', {
        params: { path: { request_id: requestId } },
    });
}

export async function removeFriendship(friendshipId: number): Promise<void> {
    await typedClient.DELETE('/friends/friendship/{friendship_id}', {
        params: { path: { friendship_id: friendshipId } },
    });
}

export type BlockedAccount = { id: number; profile: { username: string | null } };
export async function getBlockedAccounts(accountId: number, after?: string, signal?: AbortSignal): Promise<{ items: BlockedAccount[]; nextAfter: string | null }> {
    const { data, response } = await typedClient.GET('/friends/blocks', { params: { query: { after } }, signal });
    const items = requireUnique(readArray(data, 50).map(value => {
        const account = readRecord(value);
        const profile = readRecord(account.profile);
        return { id: readId(account.id), profile: { username: readNullableText(profile.username) } };
    }), account => account.id);
    if (items.some(account => account.id === accountId)) invalidResponse();
    return { items, nextAfter: readNextCursor(response, 'X-Skaters-Next-After', after) };
}
export async function blockAccount(userId: number): Promise<void> {
    await typedClient.PUT('/friends/blocks/{user_id}', { params: { path: { user_id: userId } } });
}
export async function unblockAccount(userId: number): Promise<void> {
    await typedClient.DELETE('/friends/blocks/{user_id}', { params: { path: { user_id: userId } } });
}

export type AccountAbuseReportCreate = components['schemas']['AccountAbuseReportCreate'];

export async function reportAccount(userId: number, body: AccountAbuseReportCreate): Promise<void> {
    await typedClient.POST('/friends/reports/{user_id}', { params: { path: { user_id: userId } }, body, cache: 'no-store' });
}
