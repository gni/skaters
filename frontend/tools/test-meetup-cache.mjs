import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import { updateSuccessfulQuery } from '../src/features/meetups/cache.ts';

const key = ['account', 1, 'meetups', 'pair', 2];

test('cache maintenance cannot restore pins after authorization fails', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    client.setQueryData(key, [{ owner_id: 1 }, { owner_id: 2 }]);
    await assert.rejects(client.fetchQuery({ queryKey: key, queryFn: async () => { throw new Error('Forbidden'); } }));
    assert.equal(client.getQueryState(key).status, 'error');
    assert.equal(updateSuccessfulQuery(client, key, pins => pins.filter(pin => pin.owner_id === 2)), false);
    assert.equal(client.getQueryState(key).status, 'error');
    assert.equal(updateSuccessfulQuery(client, key, () => []), false);
    assert.equal(client.getQueryState(key).status, 'error');
    await client.fetchQuery({ queryKey: key, queryFn: async () => [{ owner_id: 1 }] });
    assert.equal(updateSuccessfulQuery(client, key, () => []), true);
    assert.deepEqual(client.getQueryData(key), []);
    client.removeQueries({ queryKey: key });
    assert.equal(updateSuccessfulQuery(client, key, () => []), false);
    assert.equal(client.getQueryState(key), undefined);
  } finally {
    client.clear();
  }
});
