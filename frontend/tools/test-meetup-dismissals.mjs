import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearOtherMeetupSessions, meetupNoticeKey, pruneMeetupDismissals, readMeetupDismissals, writeMeetupDismissals } from '../src/features/meetups/meetupResume.ts';

const now = Date.now();
const expiry = now + 30 * 60 * 1000;
const incoming = { friend_id: 2, owner_id: 2, expires_at: new Date(expiry).toISOString(), latitude: 48.8, longitude: 2.3, friend_username: 'private' };
const own = { friend_id: 2, owner_id: 1, expires_at: incoming.expires_at };
const pending = meetupNoticeKey(incoming);
const agreed = meetupNoticeKey(incoming, own);
const storage = new Map();
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
} });

test('dismissed notifications survive a reload and retain no location or username', () => {
  storage.clear();
  writeMeetupDismissals(1, { [pending]: expiry, [agreed]: expiry }, now);
  assert.deepEqual(readMeetupDismissals(1, now), { [pending]: expiry, [agreed]: expiry });
  clearOtherMeetupSessions(1);
  assert.deepEqual(readMeetupDismissals(1, now), { [pending]: expiry, [agreed]: expiry });
  const raw = [...storage.values()].join('');
  assert.doesNotMatch(raw, /latitude|longitude|private|48\.8|2\.3/);
});

test('new confirmations and renewed proposals have independent notification identities', () => {
  assert.notEqual(pending, agreed);
  assert.notEqual(pending, meetupNoticeKey({ ...incoming, expires_at: new Date(expiry + 1000).toISOString() }));
  assert.notEqual(agreed, meetupNoticeKey(incoming, { ...own, expires_at: new Date(expiry + 1000).toISOString() }));
  assert.deepEqual(pruneMeetupDismissals({ [pending]: expiry }, expiry), {});
});

test('dismissals are isolated by account and cleared when signing out', () => {
  storage.clear();
  writeMeetupDismissals(1, { [agreed]: expiry }, now);
  assert.deepEqual(readMeetupDismissals(2, now), {});
  clearOtherMeetupSessions(2);
  assert.deepEqual(readMeetupDismissals(1, now), {});
  writeMeetupDismissals(2, { [pending]: expiry }, now);
  clearOtherMeetupSessions();
  assert.equal(storage.size, 0);
});

test('malformed, excessive and expired preferences cannot accumulate', () => {
  const entries = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`${index + 2}:${index + 2}:${expiry}:pending`, expiry]));
  assert.equal(Object.keys(pruneMeetupDismissals(entries, now)).length, 256);
  assert.deepEqual(pruneMeetupDismissals({ bogus: expiry, [pending]: expiry + 1 }, now), {});
  assert.deepEqual(pruneMeetupDismissals(null, now), {});
  storage.set('skaters:meetup-dismissals:v1', 'invalid JSON');
  assert.deepEqual(readMeetupDismissals(1, now), {});
});

test('unavailable browser storage does not prevent in-memory dismissal', () => {
  const original = globalThis.sessionStorage;
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('Storage disabled'); } });
  try {
    assert.deepEqual(readMeetupDismissals(1, now), {});
    assert.doesNotThrow(() => writeMeetupDismissals(1, { [pending]: expiry }, now));
    assert.doesNotThrow(() => clearOtherMeetupSessions());
  } finally {
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: original });
  }
});
