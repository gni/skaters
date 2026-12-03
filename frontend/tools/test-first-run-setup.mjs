import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isFirstRunProfile, isFirstRunSetupDismissed, dismissFirstRunSetup, clearFirstRunSetup } from '../src/shared/privacy/firstRunSetup.ts';

const entries = new Map();
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
} });

test('setup is offered only when both profile fields are explicitly null', () => {
    assert.equal(isFirstRunProfile({ username: null, country_code: null }), true);
    assert.equal(isFirstRunProfile({ username: 'skater', country_code: null }), false);
    assert.equal(isFirstRunProfile({ username: null, country_code: 'FR' }), false);
    assert.equal(isFirstRunProfile({}), false);
});

test('dismissal is scoped to an account and reset when the session ends', () => {
    clearFirstRunSetup();
    assert.equal(isFirstRunSetupDismissed(42), false);
    dismissFirstRunSetup(42);
    assert.equal(isFirstRunSetupDismissed(42), true);
    assert.equal(isFirstRunSetupDismissed(43), false);
    assert.deepEqual([...entries.values()], ['42']);
    clearFirstRunSetup();
    assert.equal(isFirstRunSetupDismissed(42), false);
    assert.equal(entries.size, 0);
});

test('a reload can restore a same-tab dismissal without storing profile information', () => {
    clearFirstRunSetup();
    entries.set('skaters:first-run-setup:v1', '42');
    assert.equal(isFirstRunSetupDismissed(42), true);
    assert.equal(isFirstRunSetupDismissed(43), false);
    clearFirstRunSetup();
});

test('blocked storage does not prevent dismissal for the current app session', () => {
    const original = globalThis.sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('Storage unavailable'); } });
    try {
        clearFirstRunSetup();
        dismissFirstRunSetup(42);
        assert.equal(isFirstRunSetupDismissed(42), true);
        assert.equal(isFirstRunSetupDismissed(43), false);
        clearFirstRunSetup();
        assert.equal(isFirstRunSetupDismissed(42), false);
    } finally {
        Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: original });
    }
});
