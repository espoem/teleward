# ADR 0009: Vitals, Alerts and the outbox

## Status

Accepted.

## Context

This slice adds the live part of Monitoring: Observations of a Station stream to the browser, a Threshold turns an out-of-range Observation into an Alert, a clinician acknowledges it, and every Alert reaches a notification Lambda through EventBridge and SQS. Three needs shape the design. A browser that reconnects must get what it missed, in order and once. An Alert and the message announcing it must never exist without each other. A notification must happen once for each Alert although every hop of the pipeline delivers at least once.

## Decision

### One ordered log per Station

- Every change a client can see is a row in `monitoring_ward_events`, keyed by `(station_id, seq)`. The writer takes the next number from `monitoring_ward_counters` with `INSERT ... ON CONFLICT DO UPDATE SET last_seq = last_seq + 1 RETURNING`, inside its own transaction. The counter row serialises writers of one Station, so the sequence has no gaps and its order is the commit order.
- A Station is the unit of ordering and access (see Station membership below). Until Beds map Patients to Stations, every Observation belongs to the one Station named by `MONITORING_STATION_ID` (default `icu-1`). This is a decision to revisit when the Beds slice lands.
- The event payload schemas live in `packages/monitoring-protocol`, one zod/mini definition shared by the api, the Lambda and the web app.

### Station membership

- A clinician may read and acknowledge only the Stations they belong to. Membership is a Cognito group named `station-<slug>` (for example `station-icu-1`). Real Cognito access tokens carry the user's groups in the `cognito:groups` claim, which `packages/identity` parses with zod/mini into `VerifiedAccessToken.stations`: only groups that start with `station-` and hold a valid Station slug count, and a malformed claim rejects the token. The local bootstrap creates `station-icu-1` and puts the doctor and the nurse in it; the patient is in no Station.
- The check fails closed. The stream answers 403 problem+json for a Station the token has no group for. `alerts(stationId)` answers FORBIDDEN. `acknowledgeAlert(id)` resolves the Station from the Alert row and answers NOT_FOUND, the same answer as for an unknown id, so an id of another Station leaks nothing and changes nothing.
- The scope says what a user may do (`user/*.read`, `user/*.write`); the group says where. Neither implies the other.

### Server-Sent Events

- `GET /stations/:stationId/events` writes SSE frames with `res.write`; the framing is four fixed fields, so no library is needed on the server. The client uses `eventsource-parser` over `fetch`, because the native `EventSource` cannot set an `Authorization` header and the token must never travel in a URL.
- Order of the middleware: rate limit, then access token, then the `user/*.read` scope, then input validation. A request without a valid token is limited before it is rejected.
- Every stream, replaying or live, tails the same table by `seq` on a short poll (500 ms by default). There is one code path, and it works unchanged when several api tasks run, because the database is the only shared state. The SSE `id` is the `seq`.
- Heartbeats are SSE comments at most 15 s apart (the ALB idle timeout is 60 s).
- The replay window is bounded by age (one hour) and by count (500 events). The age bound applies to the live tail as well: an event stamped before the window that appears late behind the tail (a slow writer) is not delivered. A client that asks for more, that is ahead of the log, or whose missed events aged out receives a `reset` event carrying the current position. The web app then reloads the Alerts over GraphQL and resumes from that position.
- A stream lives at most 15 minutes, so a token cannot outlive its expiry by more than that, and the client reconnects with a fresh one. A cap of 200 concurrent streams answers 503 with `Retry-After`. Slow clients are dropped on a write timeout. Shutdown ends every stream first.

### Thresholds and severity

- A Threshold is typed configuration (`ThresholdsSchema`, zod/mini): four optional bounds that must strictly increase, one entry per code. The defaults are bedside adult values for heart rate, SpO2, respiratory rate, systolic blood pressure and body temperature; `MONITORING_THRESHOLDS` overrides them and a malformed value stops the api at start-up.
- Observation codes are free text (`code.text`), so codes compare trimmed and lower-cased.
- A Threshold declares its UCUM unit (`/min`, `%`, `mm[Hg]`, `Cel`). An Observation is classified only when its unit is one the Threshold can convert: the same unit and its common spellings (`bpm`, `mmHg`, `°C`), plus the two explicit conversions degF to Cel and kPa to mm[Hg]. Any other unit, or no unit (a `valueString`), gets no severity and a logged warning. It never gets a wrong one: 98.6 degF is normal, not a critical 98.6 degC.
- Classification uses the number of `valueQuantity.value`, restored exactly from its stored text, so a finite value of any size classifies (1e7 is critical). A non-finite value is rejected at the FHIR boundary (400), and `evaluate` throws on one.
- Bounds: a reading at or beyond a critical bound is critical (40 and 130 are critical for the heart rate defaults), so an Alert escalates when in doubt. A reading beyond a warning bound is a warning; one exactly on a warning bound is normal.
- `DEFAULT_THRESHOLDS` is deeply frozen. Threshold codes, Alert codes, values and units are bounded and free of control characters in the zod schemas and in CHECK constraints alike, and the longest notification summary they allow is under 400 of the 500 characters the table accepts.
- Severity is `normal`, `warning` or `critical`. Only the last two raise an Alert. The UI shows each as a token colour, a shape (circle, diamond, triangle) and a word in cs and en.

### Alerts and acknowledgement

- Recording an Observation is one transaction: the Observation row, its ward event, its classification and, for `warning` and `critical`, the Alert row, the `alert.raised` ward event and the outbox row.
- `acknowledgeAlert(id)` is a GraphQL mutation behind the `user/*.write` scope and a clinician role. The acknowledger is the `sub` of the verified access token, never a client-supplied name. It is a conditional `UPDATE ... WHERE acknowledged_at IS NULL`: the first caller wins, a later or concurrent call returns the stored acknowledgement and writes no event. The operation is registered in the persisted operations manifest, so the api refuses any other document text.

### Outbox, relay and notifier

- The outbox row carries a CloudEvent (`monitoring.alert.raised`, `monitoring.alert.acknowledged`) whose id is the row id, plus the W3C trace context of the request.
- Order per aggregate. Each row gets an `aggregate_version` (1, 2, 3 ... per aggregate type and id) in the writing transaction, from a counter row whose lock queues concurrent writers, so version order is commit order. The version is unique per aggregate and travels in the CloudEvent as `aggregateversion`. The Alert is the aggregate.
- The relay reads only the oldest unpublished row of each aggregate, with `FOR UPDATE SKIP LOCKED`, in one transaction per batch of at most 10 (the `PutEvents` limit). So the events of one Alert leave in order, one per pass, and a failed head holds back only its own aggregate; two relays still never publish one row twice. It marks a row published only when the entry has an `EventId`.
- Failure is charged only to the row at fault. A permanent entry error (any `ErrorCode` except `InternalFailure` and `ThrottlingException`) adds one to `attempts`. A thrown send, a reply that does not line up (a different number of entries, or an entry with neither `EventId` nor `ErrorCode`), throttling and `InternalFailure` charge nothing: an outage of any length loses no row, and the relay loop waits with exponential backoff and equal jitter (capped at 60 s) until a batch gets through. After 20 permanent rejections a row is parked: it is logged at error level, counted in the `teleward.outbox.parked` metric, and its aggregate waits until a person clears the row. Delivery is at least once.
- The relay writes the column `aggregate_version` into the `aggregateversion` of every Detail, over whatever the payload holds. The column is the single source of truth, and an outbox row written before the column existed (its payload has no `aggregateversion`) still reaches the notifier as a valid CloudEvent.
- Backfill order. Rows written before the counter have no commit order to recover: `created_at` is when the event was built, before the writer took a lock, and PostgreSQL keeps no commit sequence for ordinary rows (`xmin` wraps and is frozen). The migration numbers them by `created_at, id`, the closest order available. It can differ from commit order only for events of one aggregate built within milliseconds of each other, and only for rows that predate the counter. Rows written after it are in commit order.
- The EventBridge client has a 3 s connection timeout and a 10 s request timeout (and the SDK reports the timeout as an error), so a blackholed connection ends the batch without charging a row. On shutdown `stop()` waits for the batch in flight for 5 s, then aborts the send and waits 5 s more, so SIGTERM cannot hang on EventBridge. An aborted batch stays unpublished and is picked again.
- The entry `Time` is sent only while EventBridge accepts it (under seven days old). The CloudEvent `time` in the Detail always carries when the event happened, so a row cleared after a week still publishes.
- EventBridge matches the prefix `monitoring.alert.` and forwards `$.detail` (the bare CloudEvent) to an SQS queue. The queue has a dead-letter queue with `maxReceiveCount` 3.
- The notifier Lambda reports batch item failures. Its idempotency key is the CloudEvent id, never the EventBridge envelope id (a retried `PutEvents` gets a new envelope). One statement does two checks: `monitoring_alert_versions` moves an Alert's stored version forward only when the event's `aggregateversion` is higher, and only then does the consumer insert into `monitoring_alert_notifications` with `ON CONFLICT (event_id) DO NOTHING`. An older event that arrives late is dropped as `stale`, a repeat is a `duplicate`, and racing consumers produce one notification per event. The insert is the dedupe check and the record that the notification happened. A malformed message is a batch item failure and ends in the dead-letter queue.
- The summary a notification carries names the Station, severity and reading, and no patient data.

## Alternatives considered

- An in-memory broadcaster for SSE: it loses events across a restart and cannot serve a second api task.
- Postgres `LISTEN/NOTIFY` for live delivery: a poll on an indexed primary key is simpler, needs no dedicated connection per stream, and is the same path as replay.
- `Date.now()` or a `bigserial` as the sequence: neither orders by commit under concurrent transactions.
- Keying the consumer on the EventBridge envelope id: it changes on a retried publish and would notify twice.

## Consequences

- The ward event log grows without bound. A retention job is not part of this ticket; the replay window already ignores old rows, so pruning is safe once added.
- A breach that repeats raises a new Alert each time. De-duplication belongs with the clinical rules for Alert fatigue and is not decided here.
- Updating an Observation (`PUT`) does not re-evaluate Thresholds.
- The acknowledger shown to users is the opaque Cognito `sub` until the directory can resolve names.
- Floci does not run the Lambda event source mapping without a container socket, so the pipeline test plays the mapping (receive, call the real handler, delete or leave). The gap is real: a wrong mapping would not fail that test. The CDK synthesis test therefore asserts the whole wiring: this queue to this function, batch size 10, `ReportBatchItemFailures`, the redrive to the dead-letter queue after 3 receives, and a function role that may only read and delete from the queue, plus the rule's own permission to send. The deploy slice (the deploy slice, ADR 0016) must verify the mapping on real AWS: send a poison message and a good one in one batch and see the good one consumed and the poison one in the dead-letter queue.
- The Alerts page speaks announcements from a first-in first-out queue, one at a time: the live region is cleared, set 50 ms later and held for 500 ms before the next message starts. Two Alerts in one tick or one SSE chunk are both spoken; the cost is a delay of about half a second per queued Alert.
- A `valueString` Observation has no unit and so raises no Alert. Devices send vitals as `valueQuantity`.
- A parked row stops its aggregate. That is deliberate (order must not break), and the metric and log say when it happens.
