import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepRecordingScreenAwake } from '../src/shared/platform/browser/wakeLock.ts';

const flush = () => new Promise(resolve => setImmediate(resolve));

class FakeSentinel extends EventTarget {
    released = false;
    releases = 0;
    async release() {
        this.releases += 1;
        this.released = true;
        this.dispatchEvent(new Event('release'));
    }
}

function setup() {
    const visibility = new EventTarget();
    visibility.visibilityState = 'visible';
    const lifecycle = new EventTarget();
    const requests = [];
    const wakeLock = { request(type) {
        assert.equal(type, 'screen');
        return new Promise((resolve, reject) => requests.push({ resolve, reject }));
    } };
    const setVisibility = state => {
        visibility.visibilityState = state;
        visibility.dispatchEvent(new Event('visibilitychange'));
    };
    return { visibility, lifecycle, wakeLock, requests, setVisibility };
}

test('foreground recording holds a single lock, releases on hide, reacquires on show and cleans up on stop', async () => {
    const env = setup();
    const stop = keepRecordingScreenAwake(env.wakeLock, env.visibility, env.lifecycle);
    assert.equal(env.requests.length, 1);
    const first = new FakeSentinel();
    env.requests[0].resolve(first);
    await flush();
    env.setVisibility('visible');
    assert.equal(env.requests.length, 1);
    env.setVisibility('hidden');
    assert.equal(first.releases, 1);
    env.setVisibility('visible');
    assert.equal(env.requests.length, 2);
    const second = new FakeSentinel();
    env.requests[1].resolve(second);
    await flush();
    stop();
    stop();
    assert.equal(second.releases, 1);
    env.setVisibility('visible');
    env.lifecycle.dispatchEvent(new Event('pageshow'));
    assert.equal(env.requests.length, 2);
});

test('a pending acquisition is released if recording stops before it resolves', async () => {
    const env = setup();
    const stop = keepRecordingScreenAwake(env.wakeLock, env.visibility, env.lifecycle);
    stop();
    const late = new FakeSentinel();
    env.requests[0].resolve(late);
    await flush();
    assert.equal(late.releases, 1);
    assert.equal(env.requests.length, 1);
});

test('hide and show while acquisition is pending cannot retain the obsolete sentinel', async () => {
    const env = setup();
    const stop = keepRecordingScreenAwake(env.wakeLock, env.visibility, env.lifecycle);
    env.setVisibility('hidden');
    env.setVisibility('visible');
    assert.equal(env.requests.length, 1);
    const obsolete = new FakeSentinel();
    env.requests[0].resolve(obsolete);
    await flush();
    assert.equal(obsolete.releases, 1);
    assert.equal(env.requests.length, 2);
    const current = new FakeSentinel();
    env.requests[1].resolve(current);
    await flush();
    assert.equal(current.released, false);
    stop();
    assert.equal(current.releases, 1);
});

test('pagehide invalidates pending requests and pageshow allows a new acquisition', async () => {
    const env = setup();
    const stop = keepRecordingScreenAwake(env.wakeLock, env.visibility, env.lifecycle);
    env.lifecycle.dispatchEvent(new Event('pagehide'));
    env.setVisibility('visible');
    const late = new FakeSentinel();
    env.requests[0].resolve(late);
    await flush();
    assert.equal(late.releases, 1);
    assert.equal(env.requests.length, 1);
    env.lifecycle.dispatchEvent(new Event('pageshow'));
    assert.equal(env.requests.length, 2);
    const current = new FakeSentinel();
    env.requests[1].resolve(current);
    await flush();
    stop();
    assert.equal(current.releases, 1);
});

test('denial and system revocation are nonfatal and do not start retry loops', async () => {
    const env = setup();
    const stop = keepRecordingScreenAwake(env.wakeLock, env.visibility, env.lifecycle);
    env.requests[0].reject(new Error('Denied'));
    await flush();
    assert.equal(env.requests.length, 1);
    env.setVisibility('hidden');
    env.setVisibility('visible');
    const sentinel = new FakeSentinel();
    env.requests[1].resolve(sentinel);
    await flush();
    await sentinel.release();
    await flush();
    assert.equal(env.requests.length, 2);
    env.setVisibility('hidden');
    env.setVisibility('visible');
    assert.equal(env.requests.length, 3);
    stop();
    const late = new FakeSentinel();
    env.requests[2].resolve(late);
    await flush();
    assert.equal(late.releases, 1);
});

test('hidden documents and unsupported browsers do not acquire a screen lock', async () => {
    const env = setup();
    const unsupported = keepRecordingScreenAwake(null, env.visibility, env.lifecycle);
    unsupported();
    env.setVisibility('hidden');
    const stop = keepRecordingScreenAwake(env.wakeLock, env.visibility, env.lifecycle);
    assert.equal(env.requests.length, 0);
    stop();
    env.setVisibility('visible');
    assert.equal(env.requests.length, 0);
});
