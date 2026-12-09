# 19. Per-context protocol packages are the contracts package

- Status: accepted
- Date: 2026-12-09

## Context

The plan names one "contracts package" holding the `zod/mini` schemas shared by the form and the server, the GraphQL SDL, the CloudEvents types and the FHIR resource types. The code has no package of that name. It has one protocol package per bounded context: `@teleward/scheduling-protocol` (booking, consultation, triage and WaitingRoom shapes), `@teleward/monitoring-protocol` (Ward events, Alert payloads, the CloudEvent envelope, trace-context ids, RUM schemas) and `@teleward/media-protocol` (Stream paths, Renditions, the WebSocket handshake). The final review asked why.

## Decision

The per-context `*-protocol` packages are the contracts package, on purpose. There is no single `contracts` package.

- **One reason to change.** A contract changes when its context changes. A single package would put the Alert payload, the booking form and the Stream path in one version, so a change to any of them would rebuild and retest every consumer, and the Nx graph (`nx affected`) would lose its signal.
- **Consumers take only what they use.** The notifier Lambda bundles `@teleward/monitoring-protocol` and nothing else ([ADR 0009](0009-vitals-alerts-and-outbox.md)); a shared package would pull Scheduling and media shapes into a function bundle. The media-gateway imports the media and scheduling protocols and, through `@teleward/runtime/trace`, one monitoring export: the `Traceparent` schema, which is the single definition of a valid W3C `traceparent` for the CloudEvent, the WebSocket offer and the SSE header (ADR 0013). It does not use the alert or CloudEvent schemas. The price is that the gateway's dependency graph contains the monitoring protocol, so a change to it rebuilds the gateway; moving `Traceparent` to a protocol of its own was weighed and rejected as one more package for one schema.
- **Dependencies stay one way.** Protocols may depend on `@teleward/domain` (the Scheduling protocol reuses the booking-window rules). The domain never depends on a protocol.
- **The same pieces exist.** The `zod/mini` schemas are shared by the form and the server (`bookAppointmentRequest`, `AssignUrgencyInput`). The CloudEvent types are `AlertCloudEvent` in the monitoring protocol, and proxyloom's `provider.upserted` comes from its own published contract package. The GraphQL SDL and its persisted-operation manifest stay with the api (`apps/api/src/interface/http/graphql.ts`, `persisted-operations.json`), because the web ships only the persisted hashes and a generated manifest, never the SDL.

### FHIR resource schemas stay server-side

`apps/api/src/clinical/interface/fhir-schemas.ts` (the Patient, Encounter and Observation request bodies and search parameters) stays in the api. The web speaks GraphQL for clinical records and never builds or parses a FHIR body, and no other package imports these schemas: their only consumers are the FHIR route handlers and their own unit test (`fhir-schemas.spec.ts`), which sits next to them. They are also strict write-side schemas whose value sets come from `@teleward/domain`, so moving them to a protocol package would add a published surface that nobody reads. The FHIR resource types themselves come from `@types/fhir` (`fhir4.*`), which both the api mappers and any later client use. Move the schemas into a `clinical-protocol` package when a second consumer exists (for example a web form that writes FHIR); the move changes imports only.

## Consequences

- A new context that has a wire shape gets its own `<context>-protocol` package, with the `attw` and `publint` checks the other protocols have.
- The statement "contracts package" in the plan is met by these packages together. The README coverage matrix links each of them.
- Clinical and Directory have no protocol package yet: Clinical's wire shape is FHIR (a standard, not our contract) and GraphQL, and Directory's is a read API whose JSON shape is the `Provider` entity of the domain package plus the opaque cursor.
