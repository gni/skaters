import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeParkSearchResults } from '../src/features/skateparks/parkSearchResults.ts';

const park = (id, name = `Park ${id}`, status = 'verified') => ({ id, name, status });

test('global park search preserves server ranking and deduplicates cached matches', () => {
  assert.deepEqual(mergeParkSearchResults([park(3), park(1, 'Current name')], [park(1, 'Old name'), park(2), park(4, 'Pending', 'pending')]), [park(3), park(1, 'Current name'), park(2)]);
});

test('park search preserves offline local matches and bounds the result count', () => {
  assert.deepEqual(mergeParkSearchResults([], [park(1)]), [park(1)]);
  assert.deepEqual(mergeParkSearchResults([park(1, 'Pending', 'pending')], []), []);
  assert.equal(mergeParkSearchResults(Array.from({ length: 30 }, (_, index) => park(index + 1)), [park(40)]).length, 20);
});
