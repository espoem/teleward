# ADR 0013: Web Vitals, Lighthouse budgets and the end-to-end trace

## Status

Accepted.

## Context

Ticket 23 lets the owner see how the web app feels to real users, and follow one click through the system. Three questions needed an answer: how browser telemetry reaches the collector, how the p75 of the Web Vitals gets to Grafana, and how one trace crosses the outbox, EventBridge and SQS. The api, media-gateway and Lambdas already had partial OpenTelemetry (`apps/api/src/telemetry.ts` loaded with `--import`, `propagation.inject` in the outbox writer, a `traceparent` field in the CloudEvent). This ADR builds on them and adds no second setup.

## Decision

### Browser telemetry leaves through the api, not straight to the collector

The browser exports OTLP/JSON to `POST /rum/v1/traces` and `POST /rum/v1/metrics` on its own origin. The api validates the body and forwards it to the collector named by `OTEL_EXPORTER_OTLP_ENDPOINT`.

- **Why not direct, with CORS:** the collector's OTLP receiver would have to be public, with an `Access-Control-Allow-Origin` list, and anyone could write any telemetry into Tempo and Prometheus. Behind the api the collector stays on a private network, and the page needs no CORS.
- **What the api does:** a 64 KiB JSON body limit; a `zod/mini` whitelist schema for each signal (`z.strictObject` at the top, plain objects below, which drop every key the schema does not name); the forwarded body is the parsed result, so an unknown key never reaches the collector. Spans: at most 100 per batch, ids as lower-case hex that are not all zero (`TraceId` and `SpanId` from `@teleward/monitoring-protocol`, the same rule as the CloudEvent `traceparent`), names without control characters, up to 32 attributes with a lower-case dotted key. Metrics: only the five Web Vital names, histograms only, at most 20 data points, bounded buckets, and one label, `teleward.route`, that must look like a React Router route id (`root` or `routes/...`, at most 80 characters). A per-client rate limit (120 a minute by default, `API_RUM_RATE_LIMIT_PER_MINUTE`); a fresh header set toward the collector (`content-type` only, so no cookie, `Authorization` or forwarded address reaches it); no redirects; a 3 s timeout; the collector's answer is read to the end so the connection is reused; and a fixed `502` problem+json when the collector fails, never the collector's error text.
- **The resource is the server's:** whatever resource the client sends is dropped and replaced by `service.name = teleward-web`, so a client cannot pass its telemetry off as the api's.
- **Cardinality:** the api remembers the first 64 distinct route ids and reports later ones as `other`, so the number of Prometheus series for the route label is bounded even when a client invents ids. A forged but well-formed value (a plausible route name, a plausible LCP) is still accepted: this is public telemetry, so the dashboard shows the traffic, not a trusted measurement.
- **What it does not check:** the attribute values of a span (text of up to 512 characters without control characters) and the plausibility of a measurement. The endpoint is public by design (a signed-out Directory page reports too), so treat the data as untrusted when reading it. With no collector configured the api answers `204` and drops the report.
- **Rate limit key:** the limiter keys on `req.ip`, which is the socket address unless `API_TRUST_PROXY` is set. Behind the ALB the socket address is the load balancer's, so with the default `0` every visitor shares one bucket of 120 requests a minute and RUM reports are dropped with `429`. Set `API_TRUST_PROXY=1` (one proxy hop, the ALB) in the ECS service so the limiter sees the visitor's address. The limiter is in memory, per task. Both modes are tested in `rum-routes.spec.ts`.
- **Routing:** the Vite dev server proxies `/rum` to the api. In production the load balancer routes `/rum` to the api like `/graphql` (ticket 17).

### Metrics: histograms from the browser SDK, delta temporality

The page records one histogram point per Web Vital per page load, with one label, `teleward.route`. Explicit bucket boundaries per metric include the "good" and "poor" thresholds (CLS needs boundaries between 0 and 1; the default 0 to 10 000 would put every CLS value in one bucket). A browser page is not a process with a running total, so the exporter uses delta temporality and the `otel-lgtm` Prometheus runs with `--enable-feature=otlp-deltatocumulative` (set through `PROMETHEUS_EXTRA_ARGS` in `compose.yaml`) to sum the deltas into cumulative series. No `service.instance.id` is sent, so a page load never creates a series.

- **Route label:** the route id of the page's first match (landing route), never `location.href`. `/auth/callback?code=...` and appointment ids therefore never reach telemetry, and the number of series is bounded by the number of routes.
- **Per-load detail:** a `web_vital <NAME>` span carries the rating, navigation type and the attribution phases (numbers and fixed enums only; selectors and URLs from the attribution build are dropped). It is for reading one slow load, not for aggregating.
- **p75:** `histogram_quantile(0.75, sum by (le, teleward_route) (last_over_time(<metric>_bucket[$__range])))`. It is the p75 of all reports so far: a series that was reported once has no `increase` yet.
- **Dashboard:** `deploy/grafana/dashboards/web-vitals.json`, mounted into the LGTM container and provisioned by `deploy/grafana/provisioning/teleward-dashboards.yaml`. Colours follow the web.dev thresholds, and each panel title states them, so the state is never colour alone.

### Sampling and tests

`VITE_RUM_SAMPLE_RATE` (0 to 1, default 1, parsed with `zod/mini` at start) is the share of page loads that start RUM. A page decides once; a sampled page records every span (`ParentBased(AlwaysOn)`). Vitest and the Lighthouse build set it to 0, and a page with rate 0 never downloads the OTel chunk. The SDK is a separate chunk loaded after the first idle callback, so it does not compete with the paint that the Lighthouse budgets measure. A bad setting or a failed start disables RUM and never breaks the page.

### Trace context: browser to api only

`@opentelemetry/instrumentation-fetch` is configured with `propagateTraceHeaderCorsUrls: []`, so only same-origin requests (the api behind the page's origin) get `traceparent`; the Cognito token endpoint and any other origin never learn a trace id. The `/rum` exports are in `ignoreUrls`, so exports are not traced. Cross-origin fetches still produce a span, with the URL but no header. `persistedRequest` takes the caller's active context before its asynchronous hash and runs `fetch` in it, because the browser's `StackContextManager` does not follow `await`. Note that the README of `instrumentation-fetch` says it is deprecated (the registry's `deprecated` flag is not set, checked 2026-12-03); it is the maintained package for the OTel 3.x SDK line today and is isolated in one file (`rum.ts`).

### One trace from the click to the notification

| Hop                   | How the trace continues                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Click (browser)       | `withActionSpan('click acknowledge-alert')` around the GraphQL call: the root span.                                                                                                                                                              |
| Browser to api        | `traceparent` header (fetch instrumentation); the api's `HttpInstrumentation` continues it.                                                                                                                                                      |
| api to outbox         | `appendToOutbox` stores `propagation.inject` of the active context in `outbox.trace_context` (existing).                                                                                                                                         |
| Outbox to EventBridge | The relay starts one `outbox.publish` PRODUCER span per row, as a child of the stored context, and puts that span's `traceparent` in the CloudEvent `Detail`. A batch holds rows of different traces, so there is a span per row, not per batch. |
| EventBridge to SQS    | The rule's target delivers `$.detail`, so the CloudEvent (with `traceparent`) is the message body.                                                                                                                                               |
| SQS to Lambda         | The notifier reads `traceparent` with `propagation.extract` (never parsed by hand) and runs `notify` in an `alert.notify` CONSUMER span.                                                                                                         |

The contract's `traceparent` regex now refuses what the propagator would: version `ff`, an all-zero trace id and an all-zero parent id.

The seam test `apps/api/test-integration/end-to-end-trace.spec.ts` proves it on floci: the api runs its real bootstrap (`src/telemetry.ts`) against an in-test OTLP receiver, a test span stands in for the click, and the test asserts one trace id with the chain click, api server span, relay publish span (a descendant of the server span) and notifier span (a child of the publish span). The real browser half is `apps/web-e2e/tests/telemetry.spec.ts`; Tempo shows both services in one trace.

### Lighthouse CI budgets

`lighthouse/lighthouserc.cjs` runs `@lhci/cli@0.16.1` three times per URL against the production build, on the signed-out shell, the Directory list in both languages and one Directory detail, and judges the median. **Lighthouse lab runs cannot measure INP**, because no user interacts with the page; Total Blocking Time is the lab proxy for it. The real INP is the RUM number in Grafana (p75 under 200 ms). The ticket's "INP < 200 ms" budget is therefore enforced in two places: TBT in the pull request, INP at p75 in production. The CI job `lighthouse` fails the pull request on a breach; reports go to a filesystem directory uploaded as an artifact (never to the public temporary storage).

**Desktop preset.** The run uses Lighthouse's desktop preset. The default mobile profile (4x CPU slowdown, slow 4G) measured an LCP of about 3.0 s on the signed-out shell `/`, over the 2.5 s limit, because of the hydration cost of the app. Teleward is a clinician's workstation tool, so desktop is the profile its users have; the cost is that a regression that only hurts slow phones is not caught here. The RUM p75 per route in production covers that gap.

**Budgets are regression guards, not the web.dev limits.** The web.dev "good" limits (LCP 2.5 s, CLS 0.1, TBT 200 ms) would pass a three-fold regression. The budgets are the measured median plus a margin for a shared runner (desktop preset, 3 runs, 2026-12-03):

| Page                             | LCP measured | LCP budget | CLS measured | CLS budget | TBT measured | TBT budget |
| -------------------------------- | ------------ | ---------- | ------------ | ---------- | ------------ | ---------- |
| `/` (signed-out shell)           | 624-646 ms   | 1500 ms    | 0.0028       | 0.02       | 0 ms         | 100 ms     |
| `/en/directory`, `/cs/directory` | 208-218 ms   | 800 ms     | 0.0011       | 0.02       | 0 ms         | 100 ms     |
| `/en/directory/<id>`             | 208-214 ms   | 800 ms     | 0.0001       | 0.02       | 0 ms         | 100 ms     |

The margin is 2.3x for the shell and 3.7x for the Directory pages on LCP, and far more on CLS and TBT, which measure about zero. A budget that is too tight on a noisy runner fails the pull request without a regression; raise it with a new measurement in this table, never by deleting the assertion.

**No signed-in page.** The signed-in monitoring grid is the heaviest page, but it needs a Cognito token for the api, and the CI job has no identity provider (floci's Cognito and the bootstrap belong to the e2e job, which runs a full stack). Starting that stack in the Lighthouse job would double its cost and tie the budget to the sign-in flow. The signed-in grid is covered by the RUM p75 per route instead.

**Port ownership.** `lighthouse/serve.sh` refuses to start when its two ports already answer and exits when either of its servers dies, so Lighthouse never measures a stranger's server.

## Consequences

- The api has one more public route, with its own limiter; production needs the collector reachable from the api and `OTEL_EXPORTER_OTLP_ENDPOINT` set on it.
- Browser metrics depend on the delta-to-cumulative flag of the LGTM image; a Prometheus without it rejects the delta histograms.
- p75 is cumulative over the range of the data; a rolling-window p75 needs two reports per series in the window, which a quiet route may not have.
- The Lighthouse budgets are tight on purpose: a slow shared runner can fail a pull request without a regression. Re-measure and update the table in this ADR before raising a budget.
- `@react-router/serve` was pinned to 8.5.2 in this branch because 8.5.3 (published 2026-11-24) was under the 14-day rule until 2026-12-08, which left `serve` 8.5.2 beside `react-router` 8.5.3 (a peer warning, two `@react-router/node` copies in the lockfile). Ticket 18 merged `@react-router/serve` 8.5.3 into `mvp`, and the merge keeps that version, so the lockfile holds one copy again and no skew remains (gap G-22).
