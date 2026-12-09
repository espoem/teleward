# ADR 0011: Booking and the WaitingRoom

## Status

Accepted.

## Context

This slice adds the Scheduling context: a patient books a Slot, arrives, waits in a queue whose order they can watch live, and a clinician calls the next patient, which opens an Encounter. Four needs shape the design. Two patients must never hold one Slot, and two clinicians must never call one patient, however many api tasks run. A patient must see their own position and nothing about anyone else. The queue must reach every screen at once, through the SSE stack of ADR 0009, not a second one. And the identity of the patient must come from the token, never from a request.

## Decision

### Layers and states

- Scheduling has the layers of Clinical and Monitoring. `packages/domain/src/scheduling` holds the rules with no I/O: the Appointment states, the transition table, the Slot grid, the triage urgency and the WaitingRoom order. `apps/api/src/scheduling` has `application` (use cases and the ports they need), `infrastructure` (Drizzle) and `interface` (REST and FHIR).
- Appointment states are the FHIR R4 `Appointment.status` values: `proposed`, `booked`, `arrived`, `fulfilled`, `cancelled`, `noshow`. The domain holds the allowed moves in one frozen table and refuses any other with `IllegalTransitionError`. A table-driven test walks all 36 pairs. `fulfilled`, `cancelled` and `noshow` are final.
- FHIR R4 has no "in progress" Appointment status: once the consultation starts, the Encounter carries it. "Call next" therefore moves the Appointment to `fulfilled` and opens an `in-progress` Encounter that links back to it.
- A Slot is 30 minutes on the UTC half hour grid, from now to 90 days ahead. The form never asks for a local time: the patient picks a day and then one of that day's Slots (`slotStartsBetween`), shown in their own time zone, so a zone such as Nepal (+05:45), where no local :00 or :30 is a UTC :00 or :30, still produces only valid Slots. The same rules sit in the schema shared by the web form and the api (zod/mini in `packages/scheduling-protocol`) and, for the shape of each field, in CHECK constraints.
- `@teleward/scheduling-protocol` is ESM-only and says so: `sideEffects: false`, `files` limited to `dist`, an `exports` map with `types`, `import` and `default`. Check it from the repo root with `pnpm nx run scheduling-protocol:package-check` (publint, then attw, both pinned devDependencies, run inside the package so the cwd-relative `.attw.json` is found); the package's `test` target depends on it, so `nx run-many -t test` runs it. `.attw.json` selects the `esm-only` profile, so the missing CommonJS entry is not reported as a failure.

### Booking

- `POST /appointments` takes `{stationId, start, reason}` and answers 201 with `Location`. The body is strict: a body that names a patient is refused. The Patient is the one the api linked to the token's `sub` (`identity_patient_links`). An RFC 9457 problem answers every failure, with an `errors` extension that lists the failing fields and a short code each, never the values a client sent.
- The same booking exists on the FHIR surface of ADR 0007: `POST /fhir/Appointment`. Both go through one use case.
- Double booking is prevented by a partial unique index on `(station_id, scheduled_at)` for every status that holds a Slot (all but `cancelled` and `noshow`). The database is the only referee: two simultaneous inserts get one success and one unique violation, which the interface maps to 409. A cancelled Appointment frees its Slot. The integration test books one Slot from eight clients at once and finds one row.
- The migration is additive. the stub table of the first persistence slice had no real data; the migration still keeps every legacy row, repairs what the new rules refuse (unknown statuses become `booked`, later duplicates of one Slot are cancelled) and adds the constraints, and an integration test runs it over such rows. A hostile table of reasons, Station slugs, starts, statuses and urgencies is fed to both the zod schema and the CHECK constraints on real PostgreSQL and the two must agree. The reason pattern is one source text shared by both, written without the `u` flag and with `\u` escapes so PostgreSQL's regex engine reads the identical pattern.

### Identity: who is the patient

- The Patient of a login comes from the api's own table `identity_patient_links` (`subject` is the token's `sub`, `patient_id` references the Patient, both unique), and from nothing in the token. A patient token carries no claim that names a Patient, and the api ignores a `patient` claim if one is present (verified by integration tests that forge it). `withLinkedPatient` (`apps/api/src/identity/linked-patient.ts`) wraps the token verifier: for a token with a `patient/` scope it looks up the link by `sub` and sets `patientId`; with no link, or no `sub`, there is no Patient and every patient route answers 403 (fail closed). The clinical FHIR and GraphQL compartments (ADR 0007) read the same `patientId`, so one link serves both.
- Why not a Cognito attribute. A first version carried the link as the custom attribute `custom:patient_id`, copied into a `patient` claim by the pre-token trigger. That attribute was mutable and the app clients had no write restriction, so a user could call `UpdateUserAttributes`, set the attribute to another Patient's id and act as that Patient. Making it immutable and restricting `WriteAttributes` would have worked only as long as every client and pool setting stayed right; a server-side mapping keyed by `sub` (assigned by the provider, not editable by the user) has no such dependency. Cost: one indexed primary-key lookup per patient request, and the link must be written when a patient registers (the local seed does it for the demo account: the bootstrap writes the account's `sub` as `E2E_PATIENT_SUB` into `.env.local` and `pnpm scheduling:seed` inserts the link). The migration `identity_patient_links` is additive.
- Scopes: `patient/Appointment.*` reaches the patient's own Appointments only; `user/Appointment.*` reaches those of the Stations in the clinician's `station-<slug>` groups. A token with both, with a patient scope and no Patient, or with a clinician scope and no Station, is nobody and gets 403. An Appointment outside the caller's compartment answers 404, the same as one that does not exist.
- A patient may only book for themself and cancel their own Appointment. Moving an Appointment to `fulfilled` is refused on every route except "call next". Only a clinician sets the priority.

### FHIR Appointment

- Elements stored: `status`, `priority` (the triage urgency), `start`, `end` (start plus 30 minutes), `minutesDuration`, `reasonCode.text` and two `participant` entries: the Patient and the Station as a logical `Location` with the identifier system `urn:teleward:station`. The resource schema is strict, like the other FHIR resources.
- Search: `patient` (reference), `date` (prefixes `eq gt lt ge le`, date or dateTime with a zone, at most two values that are ANDed) and `status` (a comma separated list). A Bundle `searchset` with `total` and a `next` link; the keyset cursor is the one of the other resources. The date grammar is anchored with disjoint classes (linear) and checked against the calendar.
- An update (`PUT`) needs `If-Match` (428 without, 412 if stale) and may change only `status`, and `priority` for a clinician. Everything else must equal the stored resource or the answer is 400. The Appointment is locked with `FOR UPDATE` while the version is compared, so a stale write cannot win.
- The Encounter gains `appointment` (a reference), so a `GET` of an Encounter that "call next" opened can be sent back with `PUT`. At most one Encounter exists per Appointment (a unique index). Unique violations answer 409 on every FHIR write.

### The WaitingRoom

- The WaitingRoom is not a table of its own. It is the set of a Station's Appointments in the `arrived` state, ordered by triage urgency (1 is most urgent), then by arrival time, then by id. The order is defined once in the domain (`orderWaitingRoom`) and by the same `ORDER BY` in SQL; a test checks that they agree.
- Triage urgency is a column with the default 3 until the AI triage (ADR 0014) adds it, which will assign it. Until then every patient has 3, so the order is plain first come, first served. A clinician can change it with a FHIR update. Document this wherever the number is shown.
- Joining is checking in: the patient arrives and the Appointment moves from `booked` to `arrived`. Joining again changes nothing and answers the current position. The queue holds at most 200 patients; a further arrival is refused with 409.
- Positions are live over SSE through the shared stream hub (`apps/api/src/interface/sse/stream-hub.ts`), the engine the Monitoring slice's Alert stream (ADR 0009) now runs on. The hub keeps what ADR 0009 decided: a durable numbered log per scope, replay from `Last-Event-ID`, a bounded replay window with `reset`, heartbeats at most 15 s apart, a cap on open streams (one cap per audience: the Ward feed, the WaitingRoom's clinicians and its patients, so patients cannot keep the clinicians' queue out), a stream lifetime, the rate limit before authentication, and the token only in the `Authorization` header (the web client reads the stream with `fetch`). The Monitoring route is a thin caller of the hub; its tests changed only where the token helper now creates the patient link.
- The api registers SIGTERM and SIGINT before anything else, with the media gateway's pattern (ADR 0006): `@teleward/runtime/lifecycle` is a dependency-free first preload (`node --import @teleward/runtime/lifecycle --import ./dist/telemetry.js dist/main.js`). A signal during module loading or the startup migrations is remembered, then drains and exits 0. `lifecycle.spec.ts` starts the built api and sends SIGTERM 50 ms into module loading. Node's own boot (tens of milliseconds) cannot be covered by any script.
- The log of a Station's WaitingRoom is `scheduling_waiting_room_events`, keyed by `(station_id, seq)`, numbered by `scheduling_waiting_room_counters` with the counter-row lock of ADR 0009, so sequence order is commit order. Three event types: `queue` (the whole queue in calling order, with names, for clinicians), `called` and `left`.
- One log, two audiences. A clinician stream sends the events as they are. A patient stream sends a projection built on the server: the position of that patient's Appointment, their own `called` and `left`, and nothing else. Another patient's name or id never reaches a patient's browser; a test searches the whole stream for them.
- Snapshots (`GET /appointments/:id/waiting-room` and `GET /stations/:stationId/waiting-room`) return the log position `seq`, read before the state. A client seeds its position from it, skips stream events at or below it, and applies the rest.

### Call next

- `POST /stations/:stationId/waiting-room/call-next` is one transaction. It selects the head of the queue with `FOR UPDATE SKIP LOCKED`, so a row another transaction holds is passed over and two simultaneous calls get two different patients. It moves the Appointment to `fulfilled` (`called_by`, `called_at`), inserts the Encounter (class `VR`, status `in-progress`, linked to the Appointment and the Patient), appends the `called` and `queue` events and the outbox event `scheduling.patient.called`. With nobody waiting the answer is 204.
- Lock order is always the Appointment rows first, then the Station's counter row. A check-in, a cancellation and a call can therefore overlap without a deadlock, and the queue each event reports is the queue as the counter holder saw it.
- Only a clinician of the Station may call.

## Alternatives considered

- A second SSE implementation for the WaitingRoom: rejected by the ticket and by sense. The hub was extracted instead.
- An exclusion constraint on a time range for double booking: Slots are a fixed grid, so equality on `(station_id, scheduled_at)` is enough and simpler.
- A `waiting_room` table: it would duplicate the Appointment state and need a second thing to keep in step with it.
- Sending a patient the whole queue and hiding the rest in the browser: the data would reach the browser.
- Taking the patient id from the request body or a query parameter: that is how one patient reads another's record.

## Consequences

- The WaitingRoom log grows without bound; the replay window already ignores old rows, so pruning is safe once added.
- Every patient has urgency 3 until the AI triage (ADR 0014) assigns it. The order by urgency is built, tested and unused in practice.
- Registration does not exist yet, so the only patient account that can book is the seeded one, linked to the demo Patient by `pnpm scheduling:seed` and the bootstrap.
- The web app calls `/appointments`, `/stations` and `/fhir` on its own origin. The dev proxy forwards them; the load balancer rules of the deploy slice must route the same three prefixes to the api.
- A Slot belongs to a Station for 30 minutes: there is no clinician calendar, working hours or room. A booking means "the Station's queue for that time".
- An Appointment that is never joined stays `booked`. No job marks a `noshow` yet; a clinician does it through a FHIR update.
