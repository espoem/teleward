# Product

<!-- impeccable:product-schema 1 -->

<!-- Written from the planning spec without the /impeccable init interview; the owner reviews it at the start of the UI slice. -->

## Platform

web

## Stack

React 19 with React Router 8 in framework mode: the public Directory is server-rendered and the clinician dashboard is a client-side SPA. Redux Toolkit holds state and redux-saga owns all I/O. Forms use React Hook Form with `zod/mini` schemas shared with the server. The API is an Express 5 modular monolith (GraphQL, FHIR R4 REST, SSE), and a separate media-gateway fans out fragmented MP4 over WebSocket. Nx 24 and pnpm 12 run the monorepo. Production runs on AWS ECS Express Mode in eu-north-1 with PostgreSQL 18.7 on RDS.

## Users

- **Clinicians in a tele-ICU (doctors; nurses are an open decision).** They watch many bedside camera Streams at once on a ward monitor or a laptop, react to Alerts from live vital signs, and switch Focus to one Bed without losing the rest of the grid. They also run consultations from the WaitingRoom and record Encounters and Observations.
- **Patients.** They book an Appointment through a validated form, wait in the WaitingRoom with a visible position, share a webcam during a consultation, and see only their own records.
- **Members of the public.** They search the healthcare provider Directory by name, specialty, and location, often on a phone.
- **Integrators.** They connect third-party apps through the FHIR R4 API with SMART on FHIR scopes.
- **Reviewers.** The project is public proof of engineering skill; reviewers read the code, the ADRs, and the measured numbers.

## Product Purpose

teleward is a tele-ICU monitoring and telemedicine consultation platform. It puts live video and live vital signs in one view, pushes Alerts instead of making clinicians poll, and keeps the patient queue current without refreshes. Success means a clinician can watch a full Station, switch Focus to a Bed with no black frame, and never miss an Alert across a network blip.

## Positioning

- Focus switching uses warm buffers: every Bed keeps a 360p Rendition live in its own SourceBuffer. Focus shows the upscaled 360p at once and swaps to 720p at the next keyframe. The switch latency is measured and published.
- The API follows the standards (FHIR R4, SMART on FHIR App Launch v2, GraphQL over HTTP, WHATWG SSE with `Last-Event-ID`, CloudEvents 1.0, RFC 9457 errors) rather than a home-made shape.
- The Directory data comes from proxyloom, an ingestion pipeline with measured accuracy against the official registries.

## Operating Context

- Ward monitors and laptops for clinicians; phones for the public Directory; desktop or phone browsers with a webcam for patients.
- Alerts and vital signs arrive over SSE, video over WebSocket into Media Source Extensions.
- Demo deployments have a time-to-live and tear themselves down; the stack also runs locally with Podman and floci.

## Capabilities and Constraints

- Bounded contexts: Identity, Scheduling, Clinical, Monitoring, Directory. One ubiquitous language across code, APIs, events, UI, and docs (GLOSSARY.md, added with the first context).
- Roles: doctor and patient. A nurse role is proposed and still open. Clinicians use multi-factor authentication. Sign-in uses Amazon Cognito with the authorization-code flow and PKCE.
- The AI triage assistant uses free OpenRouter models with a fallback list and a per-user rate limit (20 requests per minute, 50 per day on the free tier). The UI must state clearly when the daily quota is used up.
- The Directory is bilingual (Czech and English, hreflang cs/en) and server-rendered with schema.org `MedicalClinic` and `Physician` data.
- Performance budgets gate pull requests: LCP < 2.5 s, INP < 200 ms, CLS < 0.1 (Lighthouse CI, real-user p75 reported).
- Undecided: the visual world (palette, type, form language) is chosen in the UI slice; see DESIGN.md.

## Evidence on Hand

- No real patient data exists, and none may be used or implied. All Streams are synthetic (ffmpeg) or the user's own webcam.
- No customers, testimonials, clinical validation, or certification exist. Do not fabricate them. The product makes no medical-device claims and no HIPAA or GDPR certification claims.
- Directory data is public NRPZS data under CC BY 4.0 and EMA data with source acknowledgement. Attribution appears in the Directory UI.
- Measured numbers (Focus switch latency, Web Vitals p75, Lighthouse scores) go into the README once measured; until then, show none.

## Product Principles

1. Situational awareness first: the grid stays live while a clinician focuses on one Bed.
2. Never hide an event: missed Alerts and Observations replay after a reconnect, and a dropped Stream says so.
3. Claims are measured, not asserted.
4. Least privilege: each role and each integrator sees only what its scope allows.

## Accessibility & Inclusion

- WCAG 2.2 AA contrast in light and dark themes.
- Status (Alert severity, video tile state) never relies on colour alone; it also uses text or shape.
- Motion respects `prefers-reduced-motion`.
- Keyboard operation for the grid, Focus switching, and Alert acknowledgement.
