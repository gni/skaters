# Multi-worker live location

The original location connection manager delivered events only inside the worker that received a GPS update. The distributed transport uses the existing self-hosted Redis service, not an external paid provider.

## Operating mode

With shared authentication limits enabled, public workers with live location enabled subscribe to `skaters:location:events:v1`. Private-console workers publish committed revocations but do not subscribe or accept location sockets. Secure-cookie deployments already require shared authentication limits. Single-process development with shared limits disabled retains the local transport.

Operators must allow PUBLISH, SUBSCRIBE, UNSUBSCRIBE and subscription PING for the location channel in the applicable Redis ACLs. Use an isolated trusted Redis service per instance. The channel contains short-lived rounded coordinates and internal session identifiers, so it must not be readable by untrusted applications or exposed externally. No persistent coordinate keys, stream history or replay mechanism are introduced. Actual Redis ACL provisioning is outside this code-only change.

## Authorization and continuity

Each published coordinate event is bounded to 256 recipient sessions. Publication captures the currently authorized UUID-bound session pairs and their location-sharing revisions. Receiving workers check the exact local recipient session and revalidate the active adult broadcaster, adult recipient, accepted friendship, nonexpired share and matching revision against the database after acquiring the socket send lock. No event can authorize a recipient absent from its original recipient set. Legacy shares without a revision use the existing initial revision convention.

The subscriber rejects malformed and expired envelopes and suppresses repeated event IDs with bounded transient state. It never uses local delivery as a fallback after Redis failure. Subscription loss, heartbeat timeout, invalid event data or delivery failure invalidates the affected worker's connections. Client reconnect starts with an empty marker cache. Coordinates are not replayed after recovery. Database authorization remains authoritative even if a revocation publication fails.

Committed share revocations, blocking, friendship termination, account deletion and administrative containment publish removal/disconnect events after the transaction commits. The existing session-check interval also reconciles displayed markers against current authorization, covering missed control messages. A reconciliation failure closes the connection and clears the client marker cache. As with ordinary network delivery, an already in-flight message cannot be recalled. Redis Pub/Sub is not durable, and instantaneous cross-worker deletion or global connection/rate-limit enforcement is not claimed.

## Verification

The deterministic broker fixtures exercise two independent managers, exact recipient matching, duplicate suppression, delayed revision rejection, remote revocation, missed-event reconciliation, private-worker account disconnection, publication failure and subscription loss. Real Redis reconnect behavior, database concurrency, ACLs, worker overload and distributed deployment acceptance must still be checked in the owner's environment. No private coordinates or session identifiers should be logged during those checks.
