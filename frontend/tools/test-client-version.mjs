import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClientVersion, compareClientVersions, parseClientVersionPolicy, getClientUpgradeStatus } from '../src/shared/platform/clientVersion.ts';

test('canonical release versions compare numerically', () => {
  assert.deepEqual(parseClientVersion('0.2.0'), [0, 2, 0]);
  assert.equal(compareClientVersions(parseClientVersion('1.9.0'), parseClientVersion('1.10.0')), -1);
  for (const value of ['', '1.2', '01.2.3', 'v1.2.3', '1.2.3-beta', '1.2.3+build', '1.2.3\n', '2147483648.0.0', '１.２.３', null, 123]) assert.equal(parseClientVersion(value), null);
});

test('optional policy remains compatible with older servers', () => {
  assert.deepEqual(parseClientVersionPolicy({}), { min_client_version: null, recommended_client_version: null });
  assert.equal(parseClientVersionPolicy({ min_client_version: '2.0.0', recommended_client_version: '1.0.0' }), null);
  assert.equal(parseClientVersionPolicy({ min_client_version: 'malformed' }), null);
  const policy = parseClientVersionPolicy({ min_client_version: '1.2.0', recommended_client_version: '1.3.0' });
  assert.equal(getClientUpgradeStatus('1.1.9', policy), 'required');
  assert.equal(getClientUpgradeStatus('1.2.0', policy), 'recommended');
  assert.equal(getClientUpgradeStatus('1.3.0', policy), 'current');
  assert.equal(getClientUpgradeStatus(null, policy), 'unknown');
  assert.equal(getClientUpgradeStatus('1.2.0', null), 'unknown');
});
