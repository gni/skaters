import type { QueryClient } from '@tanstack/react-query';

export const accountQueryRoot = ['account'] as const;

export function accountQueryKey(accountId: number, ...scope: readonly unknown[]) {
  return [...accountQueryRoot, accountId, ...scope] as const;
}

export function clearAccountState(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: accountQueryRoot });
  const mutations = queryClient.getMutationCache();
  for (const mutation of mutations.findAll({ mutationKey: accountQueryRoot })) {
    mutations.remove(mutation);
  }
}
