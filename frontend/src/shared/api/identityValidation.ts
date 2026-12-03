import type { Profile, User, UserPublic } from './contracts';
import { invalidResponse, readBoolean, readCount, readId, readNullableText, readRecord, readText } from './responseValidation';

export function validateProfile(value: unknown): Profile {
    const profile = readRecord(value);
    return {
        username: readNullableText(profile.username ?? null),
        full_name: readNullableText(profile.full_name ?? null),
        country_code: readNullableText(profile.country_code ?? null),
        marker_emoji: readNullableText(profile.marker_emoji ?? null),
        level: readCount(profile.level),
        skate_cred: readCount(profile.skate_cred),
    };
}

export function validateAuthenticatedUser(value: unknown): User {
    const user = readRecord(value);
    const email = readText(user.email);
    const active = readBoolean(user.is_active);
    if (!email.trim() || !active) invalidResponse();
    return {
        id: readId(user.id),
        email,
        is_active: active,
        is_superuser: readBoolean(user.is_superuser),
        is_youth: readBoolean(user.is_youth),
        profile: validateProfile(user.profile),
    };
}

export function validatePublicUser(value: unknown): UserPublic {
    const user = readRecord(value);
    const profile = readRecord(user.profile);
    return {
        id: readId(user.id),
        profile: {
            username: readNullableText(profile.username),
            marker_emoji: readNullableText(profile.marker_emoji),
            skate_cred: readCount(profile.skate_cred),
        },
    };
}
