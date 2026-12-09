# teleward

Tele-ICU monitoring and telemedicine consultation platform.

- Multi-camera bedside video grid with instant Focus switching, streamed as fragmented MP4 over WebSocket into Media Source Extensions.
- Live WaitingRoom and Alerts over Server-Sent Events.
- FHIR R4 API (Patient, Encounter, Appointment, Observation) with SMART on FHIR scopes, plus GraphQL for the dashboard, backed by PostgreSQL.
- Runs locally with mise, Podman, and floci; deploys to AWS (ECS Express Mode, Lambda, RDS, Cognito).

Status: under active development. No AWS deploy has run yet, so each pending production number below is marked as such.

## Quick start

You need [mise](https://mise.jdx.dev), Podman (or Docker), and a GitHub account.

1. Create a classic personal access token with only the `read:packages` scope (GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)). GitHub Packages requires a token even for public packages, and teleward installs `@espoem/proxyloom-contracts` from there (the Directory consumer adds it). Store it in the macOS Keychain:

   ```sh
   security add-generic-password -a "$USER" -s github-packages-read -w
   ```

2. Copy the local environment file, which reads the token from the Keychain when mise loads it:

   ```sh
   cp mise.local.toml.example mise.local.toml
   mise trust
   ```

3. Install the toolchain and dependencies, then run every check:

   ```sh
   mise install
   pnpm install
   hk install --mise
   pnpm check            # Nx lint, typecheck, test, build
   hk check --all        # formatters and the other linters CI runs
   ```

The [local runbook](docs/runbooks/local.md) covers the details, including Linux and CI.

## Where each technology does real work

Every row names a technology teleward owns, the file where it does the work, the test that fails when the work breaks, and the ADR that explains the choice ("none" where no ADR weighed it). `scripts/doc-links.ts` fails CI when any link in this file points at a path that does not exist, and `scripts/docs-index.spec.ts` fails when a row loses its file or test link, when a linked source file or test no longer uses the technology in code (an identifier or an import; a word in a comment or a string does not count), or when a cited ADR does not mention it.

| Technology                     | Where it works                                                                                                                       | Test that proves it                                                                                                                    | ADR                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| React 19                       | [Bed tile](apps/web/app/stream/bed-tile.tsx)                                                                                         | [bed-tile.test.tsx](apps/web/app/stream/bed-tile.test.tsx)                                                                             | none (a stack premise, no alternative was weighed)                                           |
| Redux Toolkit                  | [stream slice](apps/web/app/stream/stream-slice.ts), [store](apps/web/app/store.ts)                                                  | [stream-slice.test.ts](apps/web/app/stream/stream-slice.test.ts)                                                                       | [0006](docs/adr/0006-media-path.md)                                                          |
| redux-saga                     | [stream saga](apps/web/app/stream/stream-saga.ts)                                                                                    | [stream-saga.test.ts](apps/web/app/stream/stream-saga.test.ts)                                                                         | [0006](docs/adr/0006-media-path.md)                                                          |
| React Router 8                 | [route table](apps/web/app/routes.ts), [server-rendered Directory](apps/web/app/routes/directory/index.tsx)                          | [routes.test.tsx](apps/web/app/routes/routes.test.tsx)                                                                                 | [0008](docs/adr/0008-public-directory-and-contract-consumer.md)                              |
| TypeScript 7                   | [base config](tsconfig.base.json)                                                                                                    | [CI job `lint, typecheck, test, build`](.github/workflows/ci.yml)                                                                      | [0001](docs/adr/0001-workspace-and-toolchain.md)                                             |
| MSE SourceBuffer               | [MSE player](apps/web/app/stream/mse-player.ts), [buffer window](apps/web/app/stream/buffer-window.ts)                               | [mse-player.test.ts](apps/web/app/stream/mse-player.test.ts), [focus-grid.spec.ts](apps/web-e2e/tests/focus-grid.spec.ts)              | [0010](docs/adr/0010-grid-and-focus-switching.md)                                            |
| WebSockets                     | [media-gateway](apps/media-gateway/src/gateway.ts)                                                                                   | [gateway.spec.ts](apps/media-gateway/src/gateway.spec.ts)                                                                              | [0006](docs/adr/0006-media-path.md)                                                          |
| Server-Sent Events             | [stream hub](apps/api/src/interface/sse/stream-hub.ts), [ward events](apps/api/src/monitoring/sse.ts)                                | [monitoring.spec.ts](apps/api/test-integration/monitoring.spec.ts), [scheduling.spec.ts](apps/api/test-integration/scheduling.spec.ts) | [0009](docs/adr/0009-vitals-alerts-and-outbox.md)                                            |
| Multi-camera video grid        | [bed grid](apps/web/app/stream/bed-grid.tsx)                                                                                         | [focus-grid.spec.ts](apps/web-e2e/tests/focus-grid.spec.ts)                                                                            | [0010](docs/adr/0010-grid-and-focus-switching.md)                                            |
| Express 5                      | [api server](apps/api/src/server.ts)                                                                                                 | [server.spec.ts](apps/api/src/server.spec.ts)                                                                                          | none (a stack premise, no alternative was weighed)                                           |
| GraphQL (Yoga, persisted)      | [GraphQL handler](apps/api/src/interface/http/graphql.ts)                                                                            | [clinical-graphql.spec.ts](apps/api/test-integration/clinical-graphql.spec.ts)                                                         | [0007](docs/adr/0007-fhir-and-graphql-boundaries.md)                                         |
| PostgreSQL 18.7 with Drizzle   | [schema](apps/api/src/infrastructure/persistence/schema.ts)                                                                          | [persistence.spec.ts](apps/api/test-integration/persistence.spec.ts)                                                                   | [0002](docs/adr/0002-persistence-drizzle-pg18.md)                                            |
| FHIR R4 telemedicine API       | [FHIR routes](apps/api/src/interface/http/fhir.ts)                                                                                   | [clinical-fhir.spec.ts](apps/api/test-integration/clinical-fhir.spec.ts)                                                               | [0007](docs/adr/0007-fhir-and-graphql-boundaries.md)                                         |
| Monorepo (Nx 24, pnpm 12)      | [nx.json](nx.json), [workspace](pnpm-workspace.yaml)                                                                                 | [CI job `lint, typecheck, test, build`](.github/workflows/ci.yml)                                                                      | [0001](docs/adr/0001-workspace-and-toolchain.md)                                             |
| Containers                     | [api image](deploy/api.Dockerfile), [compose stack](compose.yaml)                                                                    | [api-image-migrations.sh](scripts/api-image-migrations.sh), [web-runtime-config.spec.ts](scripts/web-runtime-config.spec.ts)           | [0004](docs/adr/0004-supply-chain-and-release.md)                                            |
| Kubernetes (Helm, Gateway API) | [Helm chart](deploy/helm/teleward/Chart.yaml)                                                                                        | [k8s-policy-check.spec.ts](scripts/k8s-policy-check.spec.ts)                                                                           | [0012](docs/adr/0012-kubernetes-and-ecs-express.md)                                          |
| TanStack AI                    | [triage routes](apps/api/src/triage/routes.ts), [triage panel](apps/web/app/triage/triage-panel.tsx)                                 | [triage.spec.ts](apps/api/test-integration/triage.spec.ts)                                                                             | [0014](docs/adr/0014-ai-triage-assistant.md)                                                 |
| React Hook Form                | [booking form](apps/web/app/scheduling/booking-form.tsx)                                                                             | [booking-form.test.tsx](apps/web/app/scheduling/booking-form.test.tsx)                                                                 | none; the [form's doc comment](apps/web/app/scheduling/booking-form.tsx) says how it is used |
| Zod (`zod/mini`)               | [booking schema shared by form and api](packages/scheduling-protocol/src/booking.ts)                                                 | [booking.spec.ts](packages/scheduling-protocol/src/booking.spec.ts)                                                                    | [0011](docs/adr/0011-booking-and-waitingroom.md)                                             |
| SEO                            | [meta, JSON-LD](apps/web/app/directory/seo.ts), [sitemap](apps/web/app/directory/sitemap.server.ts)                                  | [seo.test.ts](apps/web/app/directory/seo.test.ts), [directory-seo.spec.ts](apps/web-e2e/tests/directory-seo.spec.ts)                   | [0008](docs/adr/0008-public-directory-and-contract-consumer.md)                              |
| Web Vitals                     | [vitals recorder](apps/web/app/telemetry/vitals-recorder.ts), [RUM endpoint](apps/api/src/interface/http/rum-routes.ts)              | [vitals-recorder.test.ts](apps/web/app/telemetry/vitals-recorder.test.ts)                                                              | [0013](docs/adr/0013-web-vitals-and-end-to-end-trace.md)                                     |
| AWS ECS Express Mode           | [Express service construct](infra/cdk/lib/express-service.ts)                                                                        | [teleward-stack.spec.ts](infra/cdk/test/teleward-stack.spec.ts)                                                                        | [0016](docs/adr/0016-aws-production-deploy.md)                                               |
| AWS Lambda                     | [alert notifier](apps/functions/src/alert-notifier/handler.ts)                                                                       | [handler.spec.ts](apps/functions/src/alert-notifier/handler.spec.ts)                                                                   | [0009](docs/adr/0009-vitals-alerts-and-outbox.md)                                            |
| OpenTelemetry                  | [api telemetry](apps/api/src/telemetry.ts), [web trace](apps/web/app/telemetry/trace.ts)                                             | [end-to-end-trace.spec.ts](apps/api/test-integration/end-to-end-trace.spec.ts)                                                         | [0013](docs/adr/0013-web-vitals-and-end-to-end-trace.md)                                     |
| Clean Architecture             | [domain rules](packages/domain/src/scheduling/waiting-room.ts), [use case](apps/api/src/scheduling/application/call-next-patient.ts) | [scheduling.spec.ts](apps/api/test-integration/scheduling.spec.ts)                                                                     | [0011](docs/adr/0011-booking-and-waitingroom.md)                                             |
| Event-driven architecture      | [outbox](apps/api/src/infrastructure/persistence/outbox.ts), [relay](apps/api/src/monitoring/outbox-relay.ts)                        | [outbox-pipeline.spec.ts](apps/api/test-integration/outbox-pipeline.spec.ts)                                                           | [0009](docs/adr/0009-vitals-alerts-and-outbox.md)                                            |

### Owned by proxyloom

These technologies live in the [proxyloom repository](https://github.com/espoem/proxyloom), not here, and teleward makes no claim about them: FastAPI, Pydantic, the Apify Actor in a container, and the rotating HTTP proxy with per-host rate limiting. What teleward owns is the consumer side: the [directory consumer](apps/functions/src/directory-consumer/handler.ts) validates proxyloom's `provider.upserted` events against the published contracts package and feeds the public Directory ([ADR 0008](docs/adr/0008-public-directory-and-contract-consumer.md)).

## Measured numbers

Each number comes from a command, on a dated run, in a named environment. The fragment below is generated: `node scripts/evidence.ts render` writes this block from [measurements.json](docs/evidence/measurements.json), and `node scripts/evidence.ts check` fails CI when this block differs from the rendering or a table value differs from the committed samples it is computed from (`docs/evidence/*-samples.json`, `*-runs.json`). [ADR 0017](docs/adr/0017-regenerated-evidence.md) records why, and the [local runbook](docs/runbooks/local.md) (section 24) says how to refresh it.

<!-- evidence:start -->

### Focus switch latency

A switch runs from the click to the first 720p frame presented; cold means nothing was preloaded, warm means the pointer rested on the Bed first. Each cell is the p50 or p95 of one run of 20 samples per mode, so it is one run and not an average of several. Method: [local runbook, section 11](docs/runbooks/local.md) and [ADR 0010](docs/adr/0010-grid-and-focus-switching.md).

**CI run (GitHub-hosted runner)**, measured on 2026-12-09 with `pnpm nx run web-e2e:e2e-media`. Environment: GitHub-hosted ubuntu-latest runner, CI run 48288650089 on commit e10726e, job live tile in Chromium, Firefox and WebKit (Docker), Playwright 1.65.1; one run per browser, the log of the job is the source of the samples.

| Browser  | Cold p50 | Cold p95 | Warm p50 | Warm p95 |
| -------- | -------- | -------- | -------- | -------- |
| Chromium | 93 ms    | 110 ms   | 31 ms    | 63 ms    |
| Firefox  | 89 ms    | 96 ms    | 29 ms    | 46 ms    |
| WebKit   | 154 ms   | 232 ms   | 26 ms    | 42 ms    |

**Local run**, measured on 2026-12-09 with `pnpm nx run web-e2e:e2e-media --output-style=static -- -g latency`. Environment: Darwin 25.6.0 arm64, Apple M1 Pro, 8 cores, Node v26.13.1; Podman, local loopback, four Beds, dev server, Playwright 1.65.1, one run of all three browsers in one command at a load average of 6 to 7 (other applications running), every browser passed on its first attempt.

| Browser  | Cold p50 | Cold p95 | Warm p50 | Warm p95 |
| -------- | -------- | -------- | -------- | -------- |
| Chromium | 90 ms    | 103 ms   | 29 ms    | 31 ms    |
| Firefox  | 91 ms    | 120 ms   | 14 ms    | 39 ms    |
| WebKit   | 111 ms   | 133 ms   | 34 ms    | 53 ms    |

### Lighthouse and lab Web Vitals

Lab numbers, not field data: Lighthouse loads each page from a clean browser profile, so there is no user population and no interaction. It cannot measure INP; Total Blocking Time is its stand-in ([ADR 0013](docs/adr/0013-web-vitals-and-end-to-end-trace.md)). Each cell is the median of the runs per page. The performance score is Lighthouse's 0 to 100 category score; the only category run is performance.

**CI run (GitHub-hosted runner)**, measured on 2026-12-04 with `pnpm lighthouse` (desktop preset, 3 runs per page). Environment: GitHub-hosted ubuntu-latest runner (image ubuntu-26.04), Lighthouse 13.6.0, CI run 47435978553 on commit 0a01962, job Lighthouse budgets; its per-run values are in docs/evidence/lighthouse-ci-runs.json.

| Page                                                 | Performance score | LCP    | CLS    | TBT  |
| ---------------------------------------------------- | ----------------- | ------ | ------ | ---- |
| `/`                                                  | 100               | 216 ms | 0.0031 | 0 ms |
| `/en/directory`                                      | 100               | 210 ms | 0.0004 | 0 ms |
| `/cs/directory`                                      | 100               | 212 ms | 0.0004 | 0 ms |
| `/en/directory/11111111-1111-4111-8111-111111111111` | 100               | 209 ms | 0.0006 | 0 ms |

### Production

| Measure                                  | Value                                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Web Vitals p75 per route (real users)    | production: after the first deploy ([production runbook](docs/runbooks/production.md), steps 8 and 9) |
| Focus switch latency over a real network | production: after the first deploy ([production runbook](docs/runbooks/production.md), steps 8 and 9) |
| Lighthouse on the deployed site          | production: after the first deploy ([production runbook](docs/runbooks/production.md), steps 8 and 9) |

No AWS deploy has run yet, so these three rows hold no number. The RUM pipeline that fills the first one is built and tested ([ADR 0013](docs/adr/0013-web-vitals-and-end-to-end-trace.md)).

<!-- evidence:end -->

## Documentation

- [GLOSSARY.md](GLOSSARY.md): the domain language used in code, APIs, events, UI, and docs.
- [Architecture decision records](docs/adr/README.md): the index of ADRs 0001 to 0017 with their status.
- Runbooks: [local](docs/runbooks/local.md), [production](docs/runbooks/production.md), [identity](docs/runbooks/identity.md), [Kubernetes](docs/runbooks/kubernetes.md), [release](docs/runbooks/release.md) and [Renovate](docs/runbooks/renovate.md).
- [PRODUCT.md](PRODUCT.md) and [DESIGN.md](DESIGN.md).
