# Teleward Context

Canonical engineering context for humans and agents working in `espoem/teleward`. Domain terms are defined in [`GLOSSARY.md`](GLOSSARY.md); architectural decisions live in [`docs/adr/`](docs/adr/README.md).

## Bounded Contexts & Package Layout

| Context / Layer         | Responsibility                                                                            | Key Paths                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Domain**              | Pure domain types, branded IDs, state machines, invariants, compartment rules             | `packages/domain/src/{identity,scheduling,clinical,monitoring,directory,shared}`    |
| **Protocol & Identity** | Shared wire contracts and RS256 JWKS access-token verification                            | `packages/{identity,media-protocol,monitoring-protocol,scheduling-protocol}`        |
| **API**                 | Express 5 modular monolith: FHIR R4 REST, GraphQL (persisted ops in prod), SSE, AI Triage | `apps/api/src/{clinical,scheduling,monitoring,directory,identity,triage,interface}` |
| **Media Gateway**       | WebSocket fMP4 fanout (`360p`/`720p`) and patient webcam transcoding                      | `apps/media-gateway/src/`                                                           |
| **Stream Sim**          | Synthetic `ffmpeg` fMP4 multi-bed producer (`bed-1`..`bed-4`)                             | `apps/stream-sim/src/`                                                              |
| **Web**                 | React 19 + React Router 8 (SSR public Directory + SPA clinician/patient shell)            | `apps/web/app/`                                                                     |

## Non-Negotiable Invariants

- **Illegal States Unrepresentable:** Use branded domain IDs (`PatientId`, `EncounterId`, `ObservationId`, `AppointmentId`, `StationId`, `BedId`, `AlertId`), discriminated unions (`Alert` unacknowledged vs acknowledged and threshold vs stream-failure; `Observation` quantity vs text; `Encounter` period/status), explicit transition tables (`assertTransition`), and Directory `Source notice` (`SourceNotice`, distinct from Alert `Acknowledgement`).
- **Compartment & Station Isolation:**
  - Patients (`patient/*.read`, `patient/Appointment.*`) access only records linked to their `identity_patient_links` `patientId` (never from request body or token claims).
  - Clinicians (`user/*.read`, `user/*.write`) access only the `station-<slug>` groups in their verified access token across Monitoring, Scheduling, Clinical FHIR, and Media Gateway bed streams.
- **Transactional Outbox:** Cross-context `DomainEvent` rows are written in the same PostgreSQL transaction as the state change (`outbox`) and published as CloudEvents 1.0.
- **In-Memory Browser Tokens (ADR 0003):** `apps/web` never writes access/ID tokens to `localStorage` or `sessionStorage`; only transient PKCE verifier/state/nonce live in `sessionStorage` and are deleted before code exchange.

## Security & Trust Boundaries (STRIDE / OWASP)

- **Web API Proxy (`apps/web/app/api-proxy.server.ts`):** Pins `target.origin` to `DIRECTORY_API_URL` (blocks `//host` SSRF) and strips client-supplied forwarding headers (`x-forwarded-for`, `forwarded`, `x-real-ip`, `x-forwarded-host`, `x-forwarded-proto`).
- **API Edge (`apps/api/src/server.ts`):** Sets security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`), bounds `API_TRUST_PROXY`, pins FHIR Bundle links against Host-header injection, and fails closed when `accessTokens` is absent.
- **Media Gateway (`apps/media-gateway/src/`):** Verifies `user/*.read` + `station-<slug>` membership for bed viewers, revalidates consultation access periodically, and sets `ended = true` immediately on upload `close()`.
- **Local Dev vs Production:** `pnpm local:seed` strictly refuses non-loopback database hosts (`127.0.0.1` / `localhost`).

## Active Product & UI Decisions

- **UI Architecture (Wayfinder `#81` / `#87`):** **V1-B (Focus-First Night Desk)** — dark-first graphite control room with a persistent, non-hiding Critical alert top-strip banner even when the slide-over drawer is closed (WCAG 2.2 AA + Not-Colour-Alone SVG marks).
- **Roadmap:** Tracked in [Wayfinder Map #81](https://github.com/espoem/teleward/issues/81) (`PR-S1` `#82` through `PR-S5` `#86`).
