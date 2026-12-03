import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRideGpx } from '../src/features/rides/gpxExport.ts';

const start = Date.parse('2026-01-01T10:00:00Z');
const ride = { id: 12, user_id: 7, title: '<Ride> & "quote" \'apostrophe\' \u0001', start_time: new Date(start).toISOString(), end_time: new Date(start + 60000).toISOString(), path_data: [[0, 180, start], [0.0000001, -0.0000001, start + 60000]] };

test('GPX 1.1 escapes XML, encodes valid decimals and UTC timestamps, and excludes account identifiers', () => {
    const result = createRideGpx(ride, 7);
    assert.equal(result.filename, 'skaters-ride-2026-01-01-12.gpx');
    assert.match(result.content, /<gpx version="1\.1" creator="Skaters" xmlns="http:\/\/www\.topografix\.com\/GPX\/1\/1">/);
    assert.ok(result.content.includes('&lt;Ride&gt; &amp; &quot;quote&quot; &apos;apostrophe&apos; \ufffd'));
    assert.ok(result.content.includes('<trkpt lat="0" lon="-180"><time>2026-01-01T10:00:00.000Z</time></trkpt>'));
    assert.ok(result.content.includes('lat="0.0000001" lon="-0.0000001"'));
    assert.ok(!result.content.includes('user_id'));
    assert.ok(!result.content.includes('\u0001'));
    assert.match(result.content, /<\/trkseg>\s*<\/trk>\s*<\/gpx>\s*$/);
});

test('GPX refuses foreign accounts, invalid coordinates, invalid time ordering and oversized tracks', () => {
    assert.throws(() => createRideGpx(ride, 8));
    for (const point of [[91, 0, start], [0, Infinity, start], [0, 0, NaN], [0, 0, start + 0.1], [0, 0, start - 16000], [0, 0, start + 76000]]) {
        assert.throws(() => createRideGpx({ ...ride, path_data: [point, ride.path_data[1]] }, 7));
    }
    assert.throws(() => createRideGpx({ ...ride, path_data: [ride.path_data[0], ride.path_data[0]] }, 7));
    assert.throws(() => createRideGpx({ ...ride, path_data: Array(5001).fill(ride.path_data[0]) }, 7));
    assert.throws(() => createRideGpx({ ...ride, end_time: 'invalid' }, 7));
});
