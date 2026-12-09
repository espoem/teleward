### Focus switch latency

Measured on 2026-12-04 with `pnpm nx run web-e2e:e2e-media -- -g latency`. Environment: Darwin 25.6.0 arm64, Apple M1 Pro, 8 cores, Node v26.13.1; Chromium only: Firefox and WebKit timed out in two attempts while the machine ran at a load average of 14 to 20 with another application running, so they are not shown (the three-browser ranges of 2026-12-02 are in the local runbook, section 11). Podman, local loopback, four Beds, dev server, Playwright 1.65.1. A switch runs from the click to the first 720p frame presented; cold means nothing was preloaded, warm means the pointer rested on the Bed first. Each cell is one run of 20 samples per mode. Method: [local runbook, section 11](docs/runbooks/local.md) and [ADR 0010](docs/adr/0010-grid-and-focus-switching.md).

| Browser  | Cold p50 | Cold p95 | Warm p50 | Warm p95 |
| -------- | -------- | -------- | -------- | -------- |
| Chromium | 90 ms    | 93 ms    | 29 ms    | 30 ms    |

### Lighthouse and lab Web Vitals

Lab numbers, not field data: Lighthouse loads each page from a clean browser profile, so there is no user population and no interaction. It cannot measure INP; Total Blocking Time is its stand-in ([ADR 0013](docs/adr/0013-web-vitals-and-end-to-end-trace.md)). Each cell is the median of the runs per page. The performance score is Lighthouse's 0 to 100 category score; the only category run is performance.

**CI run (GitHub-hosted runner)**, measured on 2026-12-04 with `pnpm lighthouse` (desktop preset, 3 runs per page). Environment: GitHub-hosted ubuntu-latest runner (image ubuntu-26.04), Lighthouse 13.6.0, CI run 47435978553 on commit 0a01962, job Lighthouse budgets.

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
