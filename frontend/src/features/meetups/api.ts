import { API_URL, writeShare } from '@/shared/api/client';
import { requireData, typedClient } from '@/shared/api/typedClient';
import { validateRoute } from '@/shared/api/routeValidation';
import { invalidResponse, readArray, readFinite, readId, readNullableText, readRecord, readTimestamp, requireUnique } from '@/shared/api/responseValidation';
import type { components } from '@/shared/api/generated';
import type { ParkRoute, ParkRouteMode } from '@/features/skateparks';

export type MeetupSpot = components['schemas']['VisibleSpot'];
export type ActiveMeetupSpot = components['schemas']['ActiveSpot'];

export function listedMeetupParkName(spot: ActiveMeetupSpot): string | null {
    return typeof spot.skatepark_id === 'number' && Number.isSafeInteger(spot.skatepark_id) && spot.skatepark_id > 0 &&
        typeof spot.skatepark_name === 'string' && spot.skatepark_name.trim().length > 0 ? spot.skatepark_name.trim() : null;
}

function validateSpot(value: unknown): MeetupSpot {
    const data = readRecord(value);
    const parkId = data.skatepark_id == null ? null : readId(data.skatepark_id);
    const parkName = readNullableText(data.skatepark_name ?? null);
    if ((parkId === null) !== (parkName === null) || (parkName !== null && !parkName.trim())) invalidResponse();
    return {
        owner_id: readId(data.owner_id),
        latitude: readFinite(data.latitude, -90, 90),
        longitude: readFinite(data.longitude, -180, 180),
        expires_at: readTimestamp(data.expires_at),
        skatepark_id: parkId,
        skatepark_name: parkName,
    };
}

export async function getActiveMeetupSpots(accountId: number, signal: AbortSignal): Promise<ActiveMeetupSpot[]> {
    const data = (await typedClient.GET('/meetups/active', { cache: 'no-store', signal })).data;
    return requireUnique(readArray(data).map(value => {
        const row = readRecord(value);
        const spot = validateSpot(row);
        const friendId = readId(row.friend_id);
        if (friendId === accountId || (spot.owner_id !== accountId && spot.owner_id !== friendId)) invalidResponse();
        return { ...spot, friend_id: friendId, friend_username: readNullableText(row.friend_username) };
    }), spot => `${spot.friend_id}:${spot.owner_id}`);
}
export async function getMeetupSpots(friendId: number, signal: AbortSignal, accountId: number): Promise<MeetupSpot[]> {
    const data = (await typedClient.GET('/meetups/{friend_id}', { params: { path: { friend_id: friendId } }, cache: 'no-store', signal })).data;
    const spots = requireUnique(readArray(data, 2).map(validateSpot), spot => spot.owner_id);
    if (friendId === accountId || spots.some(spot => spot.owner_id !== accountId && spot.owner_id !== friendId)) invalidResponse();
    return spots;
}
export const setMeetupSpot = (friendId: number, latitude: number, longitude: number, acceptPinExpiresAt?: string): Promise<void> => {
    const proposal: components['schemas']['SpotProposal'] = { latitude, longitude, accept_pin_expires_at: acceptPinExpiresAt };
    return writeShare(`${API_URL}/meetups/${friendId}`, 'PUT', JSON.stringify(proposal));
};
export async function removeMeetupSpot(friendId: number): Promise<void> {
    await typedClient.DELETE('/meetups/{friend_id}', { params: { path: { friend_id: friendId } } });
}
export type MeetupRouteTarget = 'own' | 'friend';
export async function getMeetupRoute(friendId: number, pin: MeetupRouteTarget, pinExpiresAt: string, mode: ParkRouteMode, [latitude, longitude]: [number, number], signal: AbortSignal): Promise<ParkRoute> {
    const data = requireData((await typedClient.POST('/meetups/{friend_id}/route', {
        params: { path: { friend_id: friendId }, query: { pin } },
        body: { latitude, longitude, mode, pin_expires_at: pinExpiresAt },
        cache: 'no-store', signal,
    })).data);
    return validateRoute(data);
}
