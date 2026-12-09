# 18. Bounded contexts and their layers

- Status: accepted
- Date: 2026-12-09

## Context

teleward has five bounded contexts: Identity, Scheduling, Clinical, Monitoring and Directory. The plan asks for each to be built "in depth" with domain, application, infrastructure and interface layers, and for one shared domain package with entities, value objects and domain events per context, free of framework dependencies. Scheduling met that from the start ([ADR 0011](0011-booking-and-waitingroom.md)). Clinical and Monitoring did not: the Threshold rules and Alert logic sat in a flat `apps/api/src/monitoring` folder next to SQL, and Clinical and Directory existed only as persistence files. The final review found it.

## Decision

Every context that has behaviour has the same shape. Dependencies point inward: interface to application to domain, and infrastructure to application ports and domain.

| Layer          | Where                                   | What it holds                                                                                          |
| -------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Domain         | `packages/domain/src/<context>`         | Entities, value objects, rules and domain events. Pure TypeScript: no Drizzle, Express, zod or I/O.    |
| Application    | `apps/api/src/<context>/application`    | Use cases and the ports (interfaces) they need from storage. Records are domain entities.              |
| Infrastructure | `apps/api/src/<context>/infrastructure` | Drizzle stores and mappers that implement the ports; configuration parsing (zod/mini) for the context. |
| Interface      | `apps/api/src/<context>/interface`      | HTTP, FHIR and SSE adapters. They parse input, call a use case and shape the answer.                   |
| Module         | `apps/api/src/<context>/module.ts`      | Wires a store into the use cases; `server.ts` composes the modules.                                    |

What each context holds now:

- **Identity.** Roles and SMART scopes (`domain/identity`). The api's link between a token's `sub` and a Patient stays a small adapter (`apps/api/src/identity/linked-patient.ts`): it has no rules of its own beyond failing closed.
- **Scheduling.** Unchanged: Appointment life cycle, Slot and WaitingRoom order in the domain, use cases in `scheduling/application`.
- **Clinical.** Entities `Patient`, `Encounter` and `Observation`, the FHIR value sets, the `Compartment` value object (who may see which records, `compartmentOf`) and `VersionMatch` (which versions an `If-Match` may replace), the rule that a period cannot end before it starts, and the event `clinical.observation.recorded`. Use cases: `recordsOver` (find, list, count, create and update with an outcome of updated, version-mismatch or not-found) and the link rules (an Encounter of an Appointment belongs to the Appointment's Patient; an Observation of an Encounter belongs to the Encounter's Patient). The repository ports take plain filters, so no Drizzle `SQL` leaves the infrastructure layer. The Drizzle mappers turn rows into frozen entities; the earlier unused `patient-mapper.ts` was removed.
- **Monitoring.** The Threshold rules (nesting bounds, unit conversion, `evaluate`), the Severity scale, the `Alert` entity with its first-acknowledger-wins rule (`acknowledge`), and the events `monitoring.alert.raised` and `monitoring.alert.acknowledged`. Use cases: `recordObservation` (store the Observation, append its Ward event, and when the reading breaches a Threshold raise an Alert in the same transaction), `acknowledgeAlert`, `listAlerts`. The Alert is read under a row lock (`FOR UPDATE`) and then acknowledged by the domain rule, so two clinicians pressing the button together still produce one winner. Parsing `MONITORING_THRESHOLDS` is infrastructure (`thresholds-config.ts`) and reuses the domain's `thresholdViolation` as its schema rule, so the rule has one owner.
- **Directory.** The `Provider` entity with the `Address`, `GeoPoint`, `Contacts` and `Attribution` value objects (deeply frozen by `createProvider`), the `Keyset` position and the page size policies. Use cases: `listProviders`, `listProviderIds`, `getProvider`. The opaque cursor is an interface detail (`directory/interface/cursor.ts`). Directory raises no domain event of its own: its read model is built from the `provider.upserted` events proxyloom publishes ([ADR 0008](0008-public-directory-and-contract-consumer.md)), so the only event of the context is an inbound contract owned by proxyloom.

Two choices follow from this:

- **Clinical raises, Monitoring reacts, in process.** Storing an Observation and judging it must commit together, so Monitoring's `recordObservation` stores the Observation through its transaction port, builds `clinical.observation.recorded` from the stored record and judges the event's data. The event is not written to the outbox: no new CloudEvent type or EventBridge contract exists. Clinical's `recordObservation` option (`ClinicalOptions` in `apps/api/src/clinical/module.ts`) is how the Observation route reaches that use case, so the FHIR interface never imports Monitoring.
- **Cross-context adapters stay in shared places.** `apps/api/src/interface/http/graphql.ts` serves Clinical lists and Monitoring Alerts through one schema. It stays in the shared HTTP interface and calls the use cases of both contexts; splitting the SDL per context would split one persisted-operation manifest and one complexity limit. The outbox writer, the outbox relay (`infrastructure/messaging`), the Drizzle schema and keyset paging (`shared/paging.ts`) serve every context and have no single owner. The Drizzle schema stays one file because the migrations snapshot is generated from it.

Domain package rules: files import only each other and `tslib`. Value objects and events are copied and deeply frozen, and each has a test that mutates the caller's input after creation.

### The shared runtime package

`packages/runtime` (`@teleward/runtime`) holds what the api, the media gateway, the stream simulator, the Lambdas and the scripts used to copy: the process lifecycle preload (`lifecycle`), the OpenTelemetry bootstrap of a Node service (`telemetry`, with each service passing its own instrumentations), the OTLP URL rule (`otlp`), the loopback host rule (`loopback`, one owner of what "this machine" means), the shared zod shapes for a port and a bounded integer setting (`config`), and the connection span and `traceparent` check (`trace`, ADR 0013). It uses subpath exports so the lifecycle preload, which must run before anything heavy loads, imports no OpenTelemetry and no zod: `node --import @teleward/runtime/lifecycle --import ./dist/telemetry.js dist/main.js`. The Lambda bundle aliases `otlp` and `trace` to their source, as it does for the monitoring protocol, because a fresh checkout has no build output.

## Consequences

- A rule that used to hide in a route or a SQL statement (a reading's meaning, who may see a record, who acknowledged first) has a unit test at the domain seam and no database.
- The Alert acknowledgement does one more statement than before (a locking select, then the update) inside the same transaction; the concurrency test in `monitoring.spec.ts` still passes.
- The monitoring-protocol package keeps its own `SEVERITIES` and `WARD_EVENT_TYPES` because its bundle is also built for the Lambdas without the domain package; a parity test (`monitoring-protocol/src/domain-parity.spec.ts`) fails when the two lists drift.
- Moving code changed import paths only. No HTTP status, body or event type changed, and every existing integration test passes unchanged except those that named a moved path.
