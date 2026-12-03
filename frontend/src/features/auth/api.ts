import { requireData, typedClient } from '@/shared/api/typedClient';
import { invalidResponse, readBoolean, readRecord } from '@/shared/api/responseValidation';
import { validateAuthenticatedUser } from '@/shared/api/identityValidation';

export async function loginUser(email: string, password: string) {
    return requireData((await typedClient.POST('/auth/login', { body: { email, password } })).data);
}

export async function deleteCurrentAccount(): Promise<boolean> {
    const { response } = await typedClient.POST('/users/me/delete', { body: { confirm: true }, cache: 'no-store' });
    return response.headers.get('x-skaters-local-cleanup-failed') !== '1';
}

export async function reauthenticate(password: string): Promise<void> {
    await typedClient.POST('/auth/reauthenticate', {
        body: { password },
    });
}

export async function registerUser(email: string, password: string, is_youth: boolean, accepted_terms_version: '1') {
    const user = validateAuthenticatedUser((await typedClient.POST('/auth/register', { body: { email, password, is_youth, accepted_terms_version } })).data);
    if (user.is_youth !== is_youth || user.is_superuser) invalidResponse();
    return user;
}
export async function requestPasswordReset(email: string) {
    return requireData((await typedClient.POST('/auth/password-reset/request', { body: { email } })).data);
}
export async function confirmPasswordReset(token: string, newPassword: string) {
    await typedClient.POST('/auth/password-reset/confirm', { body: { token, new_password: newPassword } });
}
export interface EmailVerificationStatus {
    verified: boolean;
    delivery_available: boolean;
}
export async function getEmailVerificationStatus(signal?: AbortSignal): Promise<EmailVerificationStatus> {
    const data = readRecord((await typedClient.GET('/auth/email-verification/status', { signal, cache: 'no-store' })).data);
    return { verified: readBoolean(data.verified), delivery_available: readBoolean(data.delivery_available) };
}
export async function requestEmailVerification() {
    await typedClient.POST('/auth/email-verification/request');
}
export async function confirmEmailVerification(token: string) {
    await typedClient.POST('/auth/email-verification/confirm', { body: { token } });
}
export async function getEmailChangeStatus(signal?: AbortSignal): Promise<boolean> {
    const data = readRecord((await typedClient.GET('/auth/email-change/status', { signal, cache: 'no-store' })).data);
    return readBoolean(data.delivery_available);
}

export async function requestEmailChange(email: string): Promise<void> {
    await typedClient.POST('/auth/email-change/request', { body: { email }, cache: 'no-store' });
}

export async function confirmEmailChange(token: string): Promise<void> {
    await typedClient.POST('/auth/email-change/confirm', { body: { token }, cache: 'no-store' });
}

export async function changePassword(currentPassword: string, newPassword: string) {
    return requireData((await typedClient.POST('/auth/change-password', { body: { current_password: currentPassword, new_password: newPassword } })).data);
}
