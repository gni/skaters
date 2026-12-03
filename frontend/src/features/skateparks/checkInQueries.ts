import type { QueryClient } from '@tanstack/react-query';
import { accountQueryKey } from '@/shared/api/accountQueries';

/** Refresh only the authenticated account's affected private data. */
export async function refreshCheckInQueries(queryClient: QueryClient, accountId: number, checkSession: () => void, refreshUser: () => Promise<void>): Promise<void> {
    const keys = [
        accountQueryKey(accountId, 'skateparks', 'activity'),
        accountQueryKey(accountId, 'skateparks', 'logbook'),
        accountQueryKey(accountId, 'skateparks', 'checkins'),
        accountQueryKey(accountId, 'guardians', 'pairings'),
    ];
    checkSession();
    await Promise.all(keys.map(queryKey => queryClient.cancelQueries({ queryKey })));
    checkSession();
    // Inactive caches must not restore known-outdated private activity when
    // another screen is opened. Preserve active pagination on successful refresh.
    for (const queryKey of keys) queryClient.removeQueries({ queryKey, type: 'inactive' });
    await Promise.allSettled([
        ...keys.map(async queryKey => {
            try {
                await queryClient.invalidateQueries({ queryKey }, { throwOnError: true });
            } catch {
                checkSession();
                // A failed refresh must not indefinitely display counts or a
                // guardian reference known to have changed after removal.
                await queryClient.resetQueries({ queryKey });
            }
        }),
        refreshUser(),
    ]);
}
