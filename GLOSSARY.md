# Glossary

The domain language of teleward. Code, APIs, events, UI text, and docs use these terms with these meanings. Each term names its bounded context. Terms are added by the slice that introduces them.

## Shared

- **Domain event**: a fact that happened inside one bounded context, with an id, a type, the time it occurred, and its data. Published to other contexts through the outbox as a CloudEvent.
- **Bounded context**: one of Identity, Scheduling, Clinical, Monitoring, and Directory. Each owns its model, its tables, and its events.
- **Outbox**: a transactional table in the relational store. A row is written in the same transaction as the change it announces, so the change and its message never disagree. It holds the Domain events of that change and is published to the event bus by the Outbox relay.
- **Migration**: a version-controlled SQL script that deterministically evolves the relational database schema from one revision to the next.

## Identity

- **User**: an authenticated principal with an email and role (doctor, nurse, patient) permitted to interact with the platform.
- **User pool**: the Cognito user directory holding users, groups, MFA configuration and app clients.
- **App client**: a Cognito registration for one application. The web app is a public app client: no secret, authorization-code flow with PKCE.
- **Group / role**: a Cognito group (doctor, nurse, patient) mapped to a role that controls which SMART scopes and data a user may access.
- **Access token**: the short-lived JWT (RS256) issued by Cognito that the api verifies to authorize a request. It carries `client_id`, `token_use=access`, `cognito:groups` and the SMART scopes in `scope`. The web app keeps it in memory only.
- **ID token**: the JWT carrying identity claims (email, groups) used by the web to display the signed-in user's role.
- **PKCE**: Proof Key for Code Exchange; the S256 challenge/verifier pair that lets a public SPA client use the authorization-code flow without a client secret.
- **MFA (TOTP)**: a second sign-in factor, a time-based one-time code from an authenticator app. On the local pool doctors and nurses are enrolled and patients are not; the deployed pool requires it for everyone (ADR 0016).
- **SMART scope**: an OAuth scope following SMART on FHIR (e.g. `patient/*.read`, `user/*.read`, `launch`, `openid`, `fhirUser`) granting least-privilege access to FHIR resources.

## Scheduling

- **Appointment**: a patient's booked visit to a Station. It is a FHIR R4 Appointment with the status `proposed`, `booked`, `arrived`, `fulfilled`, `cancelled` or `noshow`; the domain allows only the moves of its transition table.

## Clinical

- **Patient**: a person receiving medical care or tele-ICU monitoring.

## Monitoring

- **Bed**: a physical or virtual patient care location within a Station equipped with sensors and camera streams.
- **Alert**: the record that a reading crossed a Threshold (or that a Stream failed), with its Severity and, once acknowledged, who and when. It is pushed to clinicians, scoped to one Station (and optionally a Bed or Observation).
- **Focus**: the one Bed a clinician enlarges while the rest of the Station grid stays live.
- **Rack**: the strip at the top of the Station view, one round cap per Bed. Each cap shows the Bed's worst state, and a click moves Focus to that Bed. The name comes from the specimen tube rack that gives the visual world its shape.
- **Cap**: one Bed in the Rack. Its shape carries the worst state (a ring for a warning, a solid fill with "!" for critical, a hatch for offline).
- **Tile**: the card of one Bed in the Station grid, with its video and its vital signs.
- **Tile state**: the connection state of a Bed's video and vitals: live, buffering, reconnecting or offline. Always shown as a shape and a text label.
- **Vital series**: one measured signal (HR, SpO2, BP, RR, Temp) with a fixed marker colour wherever it is drawn. The colour marks the series; it never colours text.

## Directory

- **Provider**: a registered healthcare practitioner or medical organization indexed for public search and care coordination.
- **Directory**: the public, server-rendered, bilingual (cs/en) search over healthcare providers.
- **Directory read model**: the `directory_providers` table built by the consumer Lambda from `provider.upserted` events.
- **Consumer Lambda**: the Lambda that validates `provider.upserted` events and upserts the read model.
- **NRPZS**: National Register of Healthcare Providers, the upstream CC BY 4.0 source.
- **Source notice**: the licence and credit metadata attached to a Directory Provider record (distinct from Monitoring Alert Acknowledgement).

## Media path

- **Stream**: the live video of one Bed, a fragmented MP4 pushed by one producer and watched by many viewers. Its id is a lowercase slug such as `bed-1`.
- **Rendition**: one encoding of a Stream. The grid uses 360p (640x360 at 25 fps); Focus uses 720p (1280x720 at 25 fps). Each Rendition is its own Stream path, producer and cache in the media-gateway.
- **GOP**: a Group of Pictures, the frames from one keyframe up to the next. Here one GOP is one second, and one fragment.
- **Init segment**: the `ftyp` and `moov` boxes that describe a Stream's codec. A player must append it before any fragment.
- **Fragment**: one `moof` and `mdat` pair holding one GOP. It always starts at a keyframe, so a viewer can start decoding at any fragment.
- **Last GOP**: the newest complete fragment, which the media-gateway keeps so that a late joiner starts at once.
- **Late joiner**: a viewer that connects while a Stream is already running. It receives the init segment and the last GOP first.
- **media-gateway**: the Node WebSocket service that accepts a Stream from a producer and fans it out to viewers. It pings every socket under the ALB's 60-second idle timeout.
- **stream-sim**: the producer of synthetic Streams. It runs ffmpeg from a pinned container image and pushes the output to the media-gateway.
- **Producer**: a client that pushes a Stream to the media-gateway, authenticated by the ingest secret.
- **Viewer**: a clinician's browser that reads a Stream, authenticated by an access token with the `user/*.read` scope.
- **MSE**: Media Source Extensions, the browser API (`MediaSource`, or `ManagedMediaSource` on WebKit) that plays media the page appends itself.
- **Buffering**: a Tile state shown while the first image has not arrived or playback stalled. It draws the reconnecting ring with its own label.

## Clinical records and FHIR

- **Encounter**: a clinical visit or consultation between a Patient and a clinician, with a status, a class, a period, and an optional reason. Scheduling opens one when "call next" fulfils an Appointment, and it links back to that Appointment.
- **Observation**: a measurement or assertion about a Patient, such as a vital sign, recorded during or outside an Encounter. Recording an Observation emits an internal in-process `ObservationRecorded` event (not an outbox Domain event) for Monitoring evaluation on its Station.
- **FHIR resource**: a standards-based JSON object (Patient, Encounter, Observation, ...) exchanged through the FHIR R4 REST API.
- **Bundle**: a FHIR container holding a collection of resources; search results are returned as a `searchset` Bundle.
- **OperationOutcome**: the FHIR resource used to report errors from the FHIR API.
- **CapabilityStatement**: the FHIR resource published at `/fhir/metadata` that describes what the server supports.
- **ETag / If-Match**: HTTP headers carrying a resource version so concurrent updates are detected (428 without `If-Match`, 412 on mismatch).
- **Compartment**: the records a token may see: all of them (`user/*.read`) or only those of its own Patient (`patient/*.read`). A patient reaches only their own Appointments; a clinician those of the Stations in their token.
- **Persisted operation**: a GraphQL document the api knows by its sha256 hash; production runs nothing else.
- **Relay connection**: a GraphQL pagination shape (edges, nodes, pageInfo, cursors) used by the dashboard lists.

## Grid and Focus

- **Station grid**: every Bed of a Station as one Tile, all live at 360p at the same time. The grid is a layout, so a Bed in Focus keeps its elements and its buffer.
- **Warm buffer**: the 360p SourceBuffer a Bed's Tile keeps filled and playing all the time. It is what the clinician sees at the moment of a Focus request and whenever 720p is not provably on screen.
- **Preload**: opening a Bed's 720p feed before Focus is requested, because the pointer or the keyboard is on its Tile. One Bed is preloaded at a time and the feed closes two seconds after the pointer or the keyboard leaves.
- **Focus switch**: the change from a Bed's warm 360p picture to its 720p picture. The 720p video lies over the 360p one and is shown only after it has presented a frame, so no black frame appears. It starts at a keyframe because the media-gateway sends a late joiner the last GOP.
- **Switch latency**: the time from the key press or click that asks for Focus to the first 720p frame presented in the Focus view. It is measured in the page (`teleward:focus-switch` in the Performance timeline) and reported as p50 and p95, separately for a warm (preloaded) and a cold switch.
- **Roving tab stop**: the grid's keyboard model. One Focus button is in the tab order; arrow keys, Home and End move it between Beds.
- **Buffer window**: the bound on a Tile's buffer. Played video is removed once more than 6 s sit behind the playhead, down to 3 s. A full buffer drops everything behind the playhead and retries, and a Tile that still cannot append restarts at the live edge.

## Vitals, Alerts and outbox

- **Station**: one intensive care unit, the group of Beds a remote clinician watches together, and the unit of ward monitoring and of event ordering. Every Observation belongs to one Station; until Beds exist, that is the Station named by `MONITORING_STATION_ID`.
- **Threshold**: typed configuration for one Observation code with up to four strictly increasing bounds (critical low, warning low, warning high, critical high). It classifies a reading as normal, warning or critical.
- **Severity**: normal, warning or critical (the UI labels it "Alert severity"); a reading in range is normal and raises no Alert. Always shown as a shape and a text label as well as a token colour, never colour alone (the Not-Colour-Alone Rule).
- **Acknowledgement**: a clinician's confirmation of an Alert. The first one wins; it is made as the signed-in user.
- **Ward event**: a row of `monitoring_ward_events` with a gapless per-Station sequence number; the unit of SSE replay.
- **Replay window**: the age and count limit on what a reconnecting client gets replayed. Beyond it the server sends `reset`.
- **Reset**: the SSE event that tells a client the server cannot replay what it missed, so it reloads the Alerts and resumes from the position in the event.
- **Announcement queue**: the first-in first-out list of messages the Alerts page has still to speak in its live region, one at a time.
- **Outbox relay**: the process that publishes unpublished outbox rows to EventBridge in batches of at most 10 and checks the failed entries.
- **Notification**: the record in `monitoring_alert_notifications` that an Alert event was handled; its key is the CloudEvent id, which makes the consumer idempotent.
- **Notifier**: the SQS-triggered Lambda that creates Notifications and reports batch item failures.
- **Dead-letter queue**: where SQS parks a message after 3 failed receives (`maxReceiveCount`).
- **Station membership**: the Cognito group `station-<slug>` in the access token's `cognito:groups` claim. It decides which Station a clinician may read and acknowledge.
- **Aggregate version**: the position (1, 2, 3 ...) of an outbox event in its aggregate's history. The relay publishes the oldest unpublished version of each aggregate, and a consumer applies an event only if its version is newer than the last it applied.
- **Parked row**: an outbox row EventBridge rejected 20 times with an error retrying cannot fix. It is no longer picked, and the later events of its aggregate wait behind it.

## Scheduling: booking and the WaitingRoom

- **Slot**: the 30 minutes an Appointment holds, starting on the hour or the half hour (UTC; a form lists them in the patient's own time zone). A Station's Slot has at most one active Appointment; the database enforces it.
- **WaitingRoom**: a Station's queue: the Appointments that have arrived and are not yet called, in calling order (triage urgency, then arrival time). It is a view of those Appointments, not a table.
- **Join**: the patient arrives and enters the WaitingRoom. It moves the Appointment from `booked` to `arrived`; joining twice changes nothing.
- **Call next**: the clinician's one action that takes the head of the WaitingRoom, fulfils its Appointment and opens an Encounter, in one transaction. Two clinicians calling together get two different patients.
- **Triage urgency**: a number from 1 (most urgent) to 5 that orders the WaitingRoom before waiting time does. It is 3 for everyone until a clinician confirms the urgency the AI triage assistant proposes (see Proposal), or sets it by hand.
- **Position**: where a patient stands in the WaitingRoom, 1 for the next to be called. A patient sees only their own.
- **Patient link**: the api's own row that maps a login's `sub` to one Patient (`identity_patient_links`). The api reads who is booking from it, never from the request or from a token claim.
- **Stream hub**: the one SSE engine of the api (numbered log, replay, heartbeat, `reset`). Alerts and the WaitingRoom both run on it.
- **Snapshot** (WaitingRoom snapshot): the state a WaitingRoom client loads, with the log position `seq` it was read at, before it follows the stream from that position.

## Web Vitals and the end-to-end trace

- **RUM** (real-user monitoring): measurements taken in the browsers of real users, not in a lab run. The web app reports the Web Vitals of every sampled page load through the api's `/rum` endpoint.
- **Web Vital**: one of the browser's user-experience metrics. The web app records LCP (Largest Contentful Paint), INP (Interaction to Next Paint), CLS (Cumulative Layout Shift), TTFB (Time to First Byte) and FCP (First Contentful Paint).
- **p75**: the 75th percentile: the value that three quarters of the page loads beat. Web Vitals are judged at p75 per route, so one slow outlier does not hide a good page and a few good loads do not hide a slow one.
- **Route** (in telemetry): the React Router route id a page loaded on, such as `routes/directory/detail`. It is the only label of a Web Vital metric; a URL, query string or record id is never one.
- **Trace**: the tree of spans one action causes, across every process it touches, identified by one trace id.
- **Span**: one timed step of a trace (an HTTP request, a database query, a relay publish) with a parent span, attributes and a status.
- **Trace context**: the trace id, the parent span id and the sampled flag, carried between processes as the W3C `traceparent`. It travels in an HTTP header, in the outbox row's `trace_context`, and in the CloudEvent's `traceparent` extension.
- **Lighthouse budget**: a limit the median of a lab run must stay inside, set from a measured run plus a margin and not from the web.dev limits: LCP 1.5 s on the signed-out shell and 0.8 s on the Directory pages, CLS 0.02, Total Blocking Time 100 ms (ADR 0013). A pull request that breaks one fails.
- **Total Blocking Time (TBT)**: main-thread time lost to long tasks between first paint and interactivity. Lighthouse cannot measure INP (no user interacts in a lab run), so TBT is its stand-in.

## AI triage assistant

- **Triage assistant**: the chat a clinician opens next to a WaitingRoom entry. It answers in a stream, reads recent Observations and proposes a triage urgency. It only suggests: the urgency is written when the clinician confirms.
- **Proposal**: an urgency the assistant asks for, signed by the server (a token over the Appointment, the proposed urgency, the urgency in force when it was made, the rationale, the clinician, the model and an expiry). Apply sends the token back; the server writes only a call that matches it, once, and records who applied what in an audit row. It is refused as stale when the urgency has changed since, and a dismissed proposal is revoked.
- **Tool call**: the model's request to run one of the server's tools (`assignUrgency`, `recentObservations`). The server parses it, checks that it names the case of the conversation, and refuses anything else. A tool call is shown to the clinician as what the assistant did.
- **Quota**: how many assistant requests are left. There are three: the per-login limit of 20 a minute, the per-login daily cap (default 50, UTC day, kept in PostgreSQL) and the free models' own quota at OpenRouter. The UI names which one is used up.
- **Fallback list**: the ordered `:free` models the assistant tries; a model that is rate limited, down or gone before it answered hands over to the next one.

## Kubernetes and the Gateway

- **Helm chart**: the templated set of Kubernetes objects under `deploy/helm/teleward` that installs the same services as ECS Express. A **values profile** (`values.yaml`, `values-local.yaml`, `values-eks.yaml`) selects the local dependencies or the external AWS endpoints.
- **Local profile**: `values-local.yaml`, which adds in-cluster PostgreSQL 18.7 and floci and creates dev-only Secrets from values named `local.devSecrets`. It is the only profile that embeds fake credentials; none is used outside a throwaway cluster.
- **EKS profile**: `values-eks.yaml`, which references external RDS and real Cognito endpoints by name. It creates neither a database nor an emulator, and is never deployed by CI.
- **GatewayClass**: the cluster-scoped kind that names the controller implementing a Gateway. The chart owns `teleward-eg`, handled by Envoy Gateway, so it does not collide with the `eg` class the Envoy Gateway chart creates.
- **Gateway**: the listener that accepts HTTP in the local profile and HTTPS on port 443 in the EKS profile. **HTTPRoute** resources bind paths on the HTTPS listener to the web, api and media-gateway Services; the EKS profile's HTTP listener only redirects to HTTPS.
- **Envoy Gateway**: the Kubernetes implementation of Gateway API used as the entry point. It installs the Gateway API CRDs; v1.10.0 bundles CRDs v1.6.1.
- **BackendTrafficPolicy**: the Envoy Gateway policy that sets connection and stream timeouts on the api and media-gateway HTTPRoutes. `requestTimeout: 0s` removes the request deadline and `streamIdleTimeout: 3600s` keeps a quiet SSE or WebSocket stream open, unlike the ECS Express ALB's fixed 60-second idle timeout.
- **Migration Job**: the single Helm hook Job that applies Drizzle migrations before an install or upgrade. It replaces an initContainer so replicas do not run the same journal concurrently.
- **Smoke issuer**: a local-only HTTP service that serves the public JWKS for a key generated by `scripts/k8s-smoke.ts init`. It lets the smoke test present a valid access token to the api's real SSE handler without weakening authorization or committing a key.
- **Seam smoke**: the five checks in `scripts/k8s-smoke.ts` run through the Gateway on kind: the web page, api health, the web to api Directory fetch (`/en/directory`), an SSE heartbeat and the refusal of an unauthorized WebSocket upgrade. It is the test CI and the local runbook both execute; it also runs over `https://` against the EKS profile and refuses to send a bearer token over cleartext to a non-loopback host.
- **Matrix** (network matrix): the table in ADR 0012 of every client/server pair the chart's NetworkPolicies admit, each with an egress rule on the client and an ingress rule on the server, under a default-deny of both directions. `scripts/k8s-policy-check.ts` asserts the rendered policies against it.

## AWS deploy

- **TTL deploy**: a deployment that expires. The deploy workflow takes `ttl_hours` (1 to 4) and writes `expires-at` on every resource of the stacks. The deployment is not removed by the deploy itself: the hourly **Teardown** removes it once the time has passed.
- **Teardown**: the removal of an expired deployment by `scripts/aws-teardown.ts`: snapshot the database, delete the CloudFormation stacks, then remove the **Express Mode leftovers**. It is idempotent, so a rerun or a second run at once changes nothing. `--dry-run` only reports.
- **Express Mode leftovers**: what ECS Express creates on its own and may keep after its service is deleted: the shared ALB, its listener rules, target groups and security groups, its managed certificate and scaling alarms, and the log groups. The stack records their ARNs as outputs and the teardown deletes each one that still exists, except a load balancer a service of another stack still uses.
- **Cognito scope name**: how a SMART scope is spelled inside real Cognito. A resource-server scope name may not contain a slash, so `user/*.read` is `user.*.read` there and `teleward/user.*.read` in a token. `normalizeScope` maps it back to the SMART form; floci accepted the slash form.
- **Smoke steps**: the checks the deploy workflow runs against the live stack: health of the three services, the `/rum` route, the Cognito scope and TOTP tests, an unchanged user pool after the pre-token trigger is reattached, a viewer WebSocket held for 75 s, and an alert event carried through EventBridge, SQS and the notifier Lambda with a poison event redriven to the dead-letter queue.

## Patient webcam

- **Patient webcam Stream**: the live video of a patient's camera during one in-progress Encounter. The browser records it, the gateway re-encodes it to the grid's 360p H.264 and fans it out, and the clinician's Station grid shows it as a tile marked "Patient webcam". It exists only while the consultation lasts, has no 720p Rendition and is never stored.
- **Upload**: the patient's WebSocket to the media-gateway (`/upload/<encounter id>`) that carries the recorder's chunks. The token must belong to the Patient who owns that in-progress Encounter; a newer Upload replaces an older one, and the gateway closes it when the Encounter ends.

## Documentation and evidence

- **Coverage matrix**: the README table that maps each technology teleward owns to the file where it does the work, the test that proves it and the ADR that explains the choice. Technologies proxyloom owns are linked to its repository, not claimed.
- **Evidence**: a measured number shown in the README with the date, the command and the environment of the run that produced it. It lives in `docs/evidence/measurements.json`, and `scripts/evidence.ts` renders it into the README.
- **Lab run**: a measurement taken by a script on one machine with no real users, such as the Focus switch latency test or a Lighthouse run. It is the opposite of a RUM measurement, and its numbers are medians or percentiles of a few runs, never a p75 of real page loads.
- **Pending production number**: an evidence row that stays marked "production: after the first deploy" until a deployed stack has produced it.

## Delivery and supply chain

- **release-please**: the tool that opens release pull requests, versions the product, and creates tags and GitHub Releases from Conventional Commits.
- **Renovate**: the self-hosted dependency update bot that proposes upgrades through pull requests.
- **BuildKit secret**: a secret mounted only during a Docker build step, never stored as an image layer or environment variable.
- **SBOM (Software Bill of Materials)**: a machine-readable inventory of the components in a release image, here in CycloneDX JSON.
- **Build provenance**: a signed attestation describing how an artifact was built, verified with `gh attestation verify`.
- **CodeQL**: static analysis that scans TypeScript and GitHub Actions workflows for security issues.
- **Trivy**: vulnerability and misconfiguration scanner used for the filesystem and the built image.
- **gitleaks**: secret scanner that detects credentials committed to the repository.
- **dependency review**: a pull-request check that blocks high-severity vulnerabilities and denied licences in changed dependencies.
