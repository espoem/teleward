# 7. FHIR and GraphQL boundaries

- Status: accepted
- Date: 2026-11-29

## Context

Ticket 12 adds two read/write surfaces over the same clinical records: a standards-based FHIR R4 REST API for integrators and a GraphQL API with Relay connections for the dashboard. Both must stay consistent with the shared domain model.

## Decision

- **FHIR R4 REST owns interoperability.** Patient, Encounter and Observation are exposed under `/fhir` with `application/fhir+json`, `Bundle` searchsets, `OperationOutcome` errors, a `CapabilityStatement` at `/fhir/metadata`, and `ETag`/`If-Match` optimistic concurrency. SMART scopes are enforced by the existing `requireScope`/`normalizeScope`.
- **GraphQL owns the dashboard.** Yoga serves `/graphql` with Relay connections for paginated, filterable lists. It reads the same tables through the persistence layer.
- **One persistence model.** Both surfaces map to the same Drizzle tables (`clinical_patients`, `clinical_encounters`, `clinical_observations`); mappers convert rows to FHIR resources or GraphQL nodes. No duplicate store.
- **Non-FHIR REST uses RFC 9457.** Errors are `application/problem+json` through the shared `ProblemDetails` schema; `/openapi.json` describes the non-FHIR surface.
- **FHIR conformance is verified by the HL7 validator** on committed sample resources in CI.

## Consequences

- A record created through FHIR is visible in GraphQL and vice versa.
- Adding a field means updating the table, the FHIR mapper, and the GraphQL type together.
- The HL7 validator runs against samples in `apps/api/test/fixtures/fhir`.
