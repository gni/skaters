import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  readRecordingTime,
  normalizeRideTimestamp,
  normalizeRideTrackTimestamps,
} from '../src/features/rides/recordingTime.ts';
import {
  MAX_TRACK_POINTS,
  MAX_RIDE_TIMESTAMP_MS,
  RECORDING_CLOCK_DRIFT_MS,
  GPS_SAMPLE_MAX_AGE_MS,
  GPS_MAX_ACCURACY_METERS,
} from '../src/shared/utils/rideLimits.ts';

const start = 1735689600000;
const makeClock = () => ({ wallAnchor: start, monotonicAnchor: 100, lastValidWall: start });

test('consistent recording clocks advance the last valid time', () => {
  const clock = makeClock();
  assert.equal(readRecordingTime(clock, start + 1000, 1100), start + 1000);
  assert.equal(clock.lastValidWall, start + 1000);
});

test('backward wall clock movement preserves the last valid time', () => {
  const clock = makeClock();
  readRecordingTime(clock, start + 1000, 1100);
  assert.equal(readRecordingTime(clock, start + 999, 1101), null);
  assert.equal(clock.lastValidWall, start + 1000);
});

test('clock drift at the boundary is accepted', () => {
  const clock = makeClock();
  const now = start + 1000 + RECORDING_CLOCK_DRIFT_MS;
  assert.equal(readRecordingTime(clock, now, 1100), now);
});

test('excessive forward clock drift does not advance the recording', () => {
  const clock = makeClock();
  assert.equal(readRecordingTime(clock, start + 1001 + RECORDING_CLOCK_DRIFT_MS, 1100), null);
  assert.equal(clock.lastValidWall, start);
});

test('invalid monotonic clocks are rejected', () => {
  for (const value of [NaN, Infinity, 99]) {
    const clock = makeClock();
    assert.equal(readRecordingTime(clock, start + 1000, value), null);
    assert.equal(clock.lastValidWall, start);
  }
});

test('invalid wall timestamps are rejected', () => {
  for (const value of [NaN, Infinity, -1, MAX_RIDE_TIMESTAMP_MS + 1]) {
    const clock = makeClock();
    assert.equal(readRecordingTime(clock, value, 1100), null);
    assert.equal(clock.lastValidWall, start);
  }
});

test('fractional GPS timestamps normalize to integer milliseconds', () => {
  assert.equal(normalizeRideTimestamp(start + 0.75), start);
  assert.equal(normalizeRideTimestamp(start), start);
  assert.equal(normalizeRideTimestamp(MAX_RIDE_TIMESTAMP_MS), MAX_RIDE_TIMESTAMP_MS);
});

test('invalid GPS timestamps are rejected', () => {
  for (const value of [NaN, Infinity, -1, 0, MAX_RIDE_TIMESTAMP_MS + 1]) {
    assert.equal(normalizeRideTimestamp(value), null);
  }
});

test('legacy timestamp normalization preserves the original draft', () => {
  const path = [[0, 0, start + 0.25], [0, 0.0001, start + 1000.75]];
  const original = structuredClone(path);
  assert.deepEqual(normalizeRideTrackTimestamps(path), [[0, 0, start], [0, 0.0001, start + 1000]]);
  assert.deepEqual(path, original);
});

test('normalization rejects timestamps that collapse into the same millisecond', () => {
  const path = [[0, 0, start + 0.25], [0, 0.0001, start + 0.75]];
  assert.equal(normalizeRideTrackTimestamps(path), null);
});

test('normalization rejects decreasing timestamps', () => {
  assert.equal(normalizeRideTrackTimestamps([[0, 0, start + 1000], [0, 0, start]]), null);
});

test('frontend recording limits match the documented contract', () => {
  assert.equal(MAX_TRACK_POINTS, 5000);
  assert.equal(RECORDING_CLOCK_DRIFT_MS, 15000);
  assert.equal(GPS_SAMPLE_MAX_AGE_MS, 15000);
  assert.equal(GPS_MAX_ACCURACY_METERS, 50);
});
