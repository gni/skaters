import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildParkShareLink, parseParkLink } from '../src/features/skateparks/parkLink.ts';

test('park links accept only one canonical positive 32-bit ID', () => {
  assert.equal(parseParkLink('?park=1'), 1);
  assert.equal(parseParkLink('?park=2147483647'), 2147483647);
  assert.equal(parseParkLink('?filters=indoor&park=42'), 42);
  for (const search of ['', '?park=', '?park=0', '?park=-1', '?park=01', '?park=1e2', '?park=1.0', '?park=+1', '?park=1%20', '?park=2147483648', '?park=99999999999', '?park=1&park=2', '?park=1&park=1']) {
    assert.equal(parseParkLink(search), null, search);
  }
});

test('sharing constructs a clean park URL for the actual instance', () => {
  assert.equal(buildParkShareLink(42, 'https://instance.example'), 'https://instance.example/?park=42');
  assert.equal(buildParkShareLink(42, 'http://localhost:3000'), 'http://localhost:3000/?park=42');
  for (const origin of ['', 'null', 'tauri://localhost', 'capacitor://localhost', 'javascript:alert(1)', 'https://user:password@instance.example', 'https://instance.example/private', 'https://instance.example/?token=secret', 'https://instance.example/#private']) {
    assert.equal(buildParkShareLink(42, origin), null, origin);
  }
  for (const id of [0, -1, 1.5, NaN, Infinity, 2147483648]) assert.equal(buildParkShareLink(id, 'https://instance.example'), null);
});
