import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativePublicLink, parseNativePublicOrigin, publicLinkSearch } from '../src/shared/platform/native/deepLinks.ts';

const origin = 'https://skaters.example';

test('authentication retains only a valid public destination', () => {
  assert.equal(publicLinkSearch('?session=1%2C2'), '?session=1,2');
  assert.equal(publicLinkSearch('?park=12'), '?park=12');
  assert.equal(publicLinkSearch('?session=1&token=synthetic'), '');
  assert.equal(publicLinkSearch('?session=1,1'), '');
  assert.equal(publicLinkSearch('?park=1&park=2'), '');
});

test('valid configured-origin park and bounded session links', () => {
  assert.equal(parseNativePublicOrigin(origin + '/'), origin);
  assert.deepEqual(parseNativePublicLink(origin + '/?park=2147483647', origin), { kind: 'park', ids: [2147483647], destination: '/?park=2147483647' });
  assert.deepEqual(parseNativePublicLink(origin + '/?session=1%2C2,3', origin), { kind: 'session', ids: [1, 2, 3], destination: '/?session=1,2,3' });
  assert.equal(parseNativePublicLink(origin + '/?session=1,2,3,4,5,6', origin)?.ids.length, 6);
});

test('reject malformed, ambiguous and unauthorized incoming URLs', () => {
  for (const url of [
    'http://skaters.example/?park=1', 'https://other.example/?park=1',
    'https://skaters.example.evil.example/?park=1', 'https://user@skaters.example/?park=1',
    origin + '/console/?park=1', origin + '/%2e/?park=1', origin + '//?park=1',
    origin + '/?park=1#', origin + '/?park=01', origin + '/?park=2147483648',
    origin + '/?park=0', origin + '/?park=-1', origin + '/?park=1&park=2',
    origin + '/?park=1&session=2', origin + '/?park=1&token=synthetic',
    origin + '/?park=%31', origin + '/?park=1,2', origin + '/?session=1,1',
    origin + '/?session=1,,2', origin + '/?session=1,2,3,4,5,6,7',
    origin + '/?session=1,2147483648', origin + '/?session=',
  ]) assert.equal(parseNativePublicLink(url, origin), null, url);
  assert.equal(parseNativePublicLink(origin + '/?park=1', undefined), null);
  assert.equal(parseNativePublicOrigin('http://skaters.example'), null);
  assert.equal(parseNativePublicOrigin(origin + '/console/'), null);
  assert.equal(parseNativePublicOrigin(origin + '/?park=1'), null);
});
