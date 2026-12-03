import type { Profile, UserUpdate } from '@/shared/api/contracts';
import { requireData, typedClient } from '@/shared/api/typedClient';
import { validateProfile } from '@/shared/api/identityValidation';

export async function exportPersonalData(): Promise<{ content: string; filename: string }> {
    const { data } = await typedClient.POST('/users/me/export', { cache: 'no-store', parseAs: 'text' });
    const content = requireData(data);
    if (typeof content !== 'string' || new TextEncoder().encode(content).byteLength > 3 * 1024 * 1024) throw new Error('Invalid personal data export');
    const document = JSON.parse(content);
    if (!document || document.schema_version !== 1 || typeof document.exported_at !== 'string' || !document.account || !document.profile) throw new Error('Invalid personal data export');
    const date = new Date(document.exported_at);
    if (!Number.isFinite(date.getTime())) throw new Error('Invalid personal data export date');
    return { content, filename: `skaters-data-${date.toISOString().slice(0, 10)}.json` };
}

export async function updateUserProfile(profileData: UserUpdate): Promise<Profile> {
    const data = requireData((await typedClient.PUT('/users/me', { body: profileData })).data);
    return validateProfile(data);
}
