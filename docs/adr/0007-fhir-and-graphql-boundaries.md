# 7. FHIR and GraphQL boundaries

- Status: accepted
- Date: 2026-11-29

## Context

This slice adds two read/write surfaces over the same clinical records: a standards-based FHIR R4 REST API for integrators and a GraphQL API with Relay connections for the dashboard. Both must stay consistent with the shared domain model.

## Decision

- **FHIR R4 REST owns interoperability.** Patient, Encounter and Observation are exposed under `/fhir` with `application/fhir+json` (a request body in `application/json` is accepted too), `Bundle` searchsets, a `CapabilityStatement` at `/fhir/metadata` and `ETag`/`If-Match` concurrency. A searchset carries `total`, a `self` link and, while rows remain, a `next` link; `_count` (1 to 100) sets the page size and `_cursor` continues. A Bundle without a match has no `entry`.
- **Every error under `/fhir` is an `OperationOutcome`**, including 401, 403, 429 and an unknown path. Everything else answers RFC 9457 `application/problem+json`, including `/graphql` before GraphQL starts. `issue.expression` lists the failing element paths and never echoes a client value or an error message.
- **Scopes.** A token needs `user/*.read` (all records) or `patient/*.read` (only the Patient the api linked to the token's `sub` (ADR 0011; a `patient` claim is ignored), the Encounters and Observations of that Patient; a record of another Patient answers 404, so existence does not leak; a patient token without a link gets 403) to read, and `user/*.write` to create or update. Clinicians hold read and write, a patient holds read only. `/fhir` and `/graphql` mount only when a token verifier is configured, and fail closed otherwise.
- **Optimistic concurrency.** An update must send `If-Match` (RFC 9110): `*`, one strong tag or a list. A missing header is **428 Precondition Required** (a blind overwrite loses a concurrent edit), a malformed one 400, a stale or weak tag 412. The update is one `UPDATE ... WHERE id AND version IN (...)`, so of two writers holding the same version exactly one wins.
- **Strict bodies.** The zod/mini schemas accept the stored subset only and reject any other element with 400, because dropping a field of a clinical record silently is worse than refusing it. Names and codes are 1 to 200 characters without control characters or edge whitespace, dates are real calendar dates (a `dateTime` carries a zone), statuses and class codes come from the FHIR value sets, `subject` is required and must name an existing Patient (a foreign key backs it), and an Observation holds exactly one of `valueString` and `valueQuantity` (with a unit).
- **GraphQL owns the dashboard.** Yoga serves `/graphql` with forward Relay connections. It sits behind the same rate limit (first), access-token verifier and scope check as `/fhir`, and applies the same compartment. Outside `NODE_ENV=development` it runs **persisted operations only** (`@graphql-yoga/plugin-persisted-operations`, Apollo-style `sha256Hash`) and rejects introspection; every mode limits depth (6) and selected fields (60) with a small validation rule, because graphql-armor pins graphql 16 as a hard dependency. The web app owns its documents in `apps/web/app/graphql/*.graphql`; `pnpm graphql:persist` writes the manifest the api loads, and a test fails when it is stale. Codegen (`client-preset`) is not used yet: one operation, whose response the page validates with zod/mini.
- **One persistence model, one store.** Both surfaces use the same Drizzle tables through one generic store (filter, `ORDER BY id DESC`, `LIMIT`, count in SQL). Ids are `uuidv7()`, so id order is creation order and a cursor is just the last id, wrapped opaque and validated (`k1:<uuid>` in base64url). GraphQL nodes are the table rows; only the FHIR mappers translate.
- **The browser calls `/graphql` on its own origin.** The web server forwards it to the api (`routes/api-proxy.tsx`, in development as in production; ADR 0016); on Kubernetes the HTTPRoute sends it to the api first. That avoids CORS on an authenticated api.
- **FHIR conformance is verified by the HL7 validator** on committed sample resources in CI.

## Consequences

- A record created through FHIR is visible in GraphQL and vice versa.
- Adding a field means updating the table, the FHIR schema and mapper, and the GraphQL type.
- A new web query needs a `.graphql` file and `pnpm graphql:persist`.
- The patient compartment needs a Patient link for the token's `sub`. Amended by ADR 0011: the link is the api's table `identity_patient_links`, not a token claim, because a user could change a claim built from a Cognito attribute. A token with no link reads nothing (fail closed).
- The HL7 validator runs against samples in `apps/api/test/fixtures/fhir`.
