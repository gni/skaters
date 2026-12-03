# Ride track validation contract

The backend is authoritative for accepting uploaded rides. Browser and native recorders perform defensive sample filtering to improve upload reliability. GPS plausibility checks do not prove physical attendance or movement.

## Shared movement rules

- Maximum track length: 5000 points.
- Earth radius: 6371000 metres.
- Movement speed threshold: 55 kilometres per hour, converted to metres per second for calculations.
- GPS position noise allowance: 25 metres.
- Sliding movement window: 10000 milliseconds.
- Coordinates are latitude and longitude in degrees.
- Track timestamps are Unix milliseconds and must be strictly increasing.
- Count actual segment distances, including reversals, rather than net displacement.

For elapsed time in seconds and speed threshold in metres per second:

- Individual segment budget: 25 + speed * elapsed.
- Sliding-window distance budget: 50 + speed * elapsed.
- Total track distance budget: 50 + speed * elapsed since the first sample.

Reject movement exceeding an applicable budget. Equality at a movement budget is permitted.

## Backend upload requirements

- Require between 2 and 5000 track points.
- Require valid finite coordinates and timezone-aware ride timestamps.
- Require the end time to be later than the start time.
- Allow GPS timestamps within the ride time range with 15000 milliseconds of tolerance at either boundary.
- Reject elapsed durations greater than or equal to 2147483648 seconds to protect PostgreSQL INTEGER storage.
- Calculate average speed using the full elapsed duration, independently of integer duration storage.

## Native recording requirements

- Accept only finite coordinates within geographic bounds.
- Require finite GPS accuracy between 0 and 50 metres.
- Require samples to belong to the active recording time range.
- Reject future samples and samples aged 15000 milliseconds or more.
- Preserve immutable recording ownership, revision ordering and frozen upload payloads.
- Stop recording at the point limit using the existing recording lifecycle.

Native sample freshness and backend timestamp tolerance are different constraints and must not be conflated.

## Browser recording and recovery

- Normalize newly collected GPS timestamps to integer Unix milliseconds before storing them.
- Normalize legacy fractional timestamps when preparing a new upload payload, without modifying the original draft or an already frozen upload payload.
- Reject timestamp normalization that would violate strict chronological ordering. Preserve the local draft rather than dropping recorded samples.
- Apply the same 50-metre accuracy threshold and 15000-millisecond sample freshness limit as native recording.
- Compare wall-clock elapsed time with monotonic elapsed time. Stop recording on backward wall-clock movement or divergence exceeding 15000 milliseconds.
- Preserve the last consistent recording time when stopping after a clock discontinuity.
- Invalidate recording callbacks when stopping or releasing recording ownership.
- Prevent new recording while local draft recovery or exclusive ownership is uncertain.
- Retain the existing 24-hour browser recovery policy. Do not reject an otherwise valid draft solely because a backward clock adjustment places its timestamps in the future.

Browser recovery retention remains dependent on the device clock. Large forward clock adjustments can cause premature expiry, and backward adjustments can extend retention. Browser suspension and monotonic clock behavior require platform-specific verification.

## Duration policy

No practical maximum recording duration is currently established by the inspected implementations. The database integer guard is a storage constraint, not a recording lifecycle policy. Do not introduce a shorter upload limit without defining compatibility for existing unsynchronized drafts and coordinating browser, Android and iOS behavior.

## Implementation references

- Backend: backend/app/modules/rides/validation.py and contracts.py.
- Browser: frontend/src/features/rides/trackValidation.ts.
- Android: RideTrackValidation.kt, RideDatabase.kt and RideRecorder.kt.
- iOS: RideTrackValidation.swift, RideDatabase.swift and RideRecorder.swift.

Changes to shared movement rules require coordinated review of all implementations. Platform-specific acceptance remains mandatory.
