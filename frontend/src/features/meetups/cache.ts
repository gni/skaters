import type { QueryClient, QueryKey } from '@tanstack/react-query';

/** Never convert a failed authorization read into a successful cache entry. */
export function updateSuccessfulQuery<T>(
  client: QueryClient,
  key: QueryKey,
  update: (data: T) => T,
): boolean {
  const state = client.getQueryState<T>(key);
  if (state?.status !== 'success' || state.data === undefined) return false;
  client.setQueryData<T>(key, update(state.data));
  return true;
}
