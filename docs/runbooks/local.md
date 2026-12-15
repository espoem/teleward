# Local runbook

Everything here runs on macOS with Podman and on Linux with Podman or Docker. Commands that name `podman` work unchanged with `docker`.

## 1. Toolchain

```sh
mise install          # Node, pnpm, Docker Compose, hk, linters, pinned in mise.toml
mise exec -- node -v  # v26.13.1
```

`mise.toml` sets `PODMAN_COMPOSE_PROVIDER=docker-compose`, so `podman compose` runs the pinned Docker Compose 5.8.1, the same implementation CI uses.

## 2. GitHub Packages token

GitHub Packages requires a token for every install, public packages included. Use a classic personal access token with only `read:packages`.

1. Store it in the Keychain: `security add-generic-password -a "$USER" -s github-packages-read -w` (paste the token at the prompt).
2. `cp mise.local.toml.example mise.local.toml && mise trust`. The file is git-ignored and reads the token from the Keychain each time mise loads the environment.
3. Check: `mise exec -- sh -c 'test -n "$NODE_AUTH_TOKEN" && test -n "$pnpm_config__auth" && echo token loaded'`.

On Linux without a Keychain, replace the `exec(...)` template with your secret store's command (for example `pass show github/packages-read`). Never write the token into `.npmrc`: pnpm 12 ignores credentials there.

## 3. Install and check

```sh
pnpm install
hk install --mise     # pre-commit (linters, formatters) and commit-msg (commitlint) hooks
pnpm check            # nx run-many -t lint typecheck test build
pnpm affected         # only the projects a change touches (base: main)
hk check --all        # the linters CI runs
hk fix --all          # apply formatter fixes
```

### Integration tests with Testcontainers

Integration tests run against real PostgreSQL 18.7 via Testcontainers in a dedicated target:

```sh
# On macOS with Podman:
export DOCKER_HOST="unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}')"
export TESTCONTAINERS_RYUK_DISABLED="true"

mise exec -- pnpm nx run api:integration
```

Under standard Docker (or in Linux CI), Testcontainers discovers the engine socket automatically without extra environment variables.

## 4. Local stack

### One-command quickstart

```sh
pnpm local:up
```

`pnpm local:up` starts PostgreSQL 18.7, floci (Cognito), and Grafana LGTM, bootstraps `.env.local` if missing, builds `api`, `media-gateway`, and `stream-sim` if needed, runs migrations and `pnpm local:seed` (idempotent demo beds, patients, vitals, alerts, appointments, waiting room entries, and directory providers; refuses non-local `DATABASE_URL`s), falls back from port `3000` to `3010` when `3000` is occupied, and launches `api`, `media-gateway`, `stream-sim` (`bed-1`..`bed-4` at `360p,720p`), and `web`.

Open <http://localhost:5173> and sign in (password `TelewardLocal1!`):

- `doctor@teleward.local` / `nurse@teleward.local`: **Stations** shows all four live Beds (`360p` grid, `720p` on Focus), **Schedule** shows the WaitingRoom (`Call next patient` + AI triage assistant), **Patients** and **Alerts** show seeded FHIR records and threshold alerts.
- `patient@teleward.local`: **My appointments** lets you book a Slot, mark **I have arrived**, and share your webcam in a consultation.
- Public Directory: <http://localhost:5173/en/directory>.

To re-seed demo data alone against local PostgreSQL:

```sh
pnpm local:seed
```

The root `compose.yaml` starts PostgreSQL 18.7 (`postgres:18.7-alpine`), floci 2.5.0, and Grafana LGTM (`grafana/otel-lgtm:0.41.2`).

### Start

```sh
podman compose up -d --wait
```

The floci service mounts the container runtime socket from `PODMAN_SOCKET_PATH` (default `/run/podman/podman.sock`, the in-VM Podman socket). On Docker, override it before starting: `PODMAN_SOCKET_PATH=/var/run/docker.sock docker compose up -d --wait`. CI does exactly that and then checks `/health`.

All ports bind to `127.0.0.1` only. If another PostgreSQL already holds port 5432, pick a free host port with `POSTGRES_PORT=55432 podman compose up -d --wait` and set `DATABASE_URL = "postgresql://teleward:teleward_local_password@localhost:55432/teleward"` under `[env]` in `mise.local.toml` (mise sets `DATABASE_URL` for the default port).

### Apply migrations

```sh
# Apply Drizzle migrations to local PostgreSQL:
pnpm nx run api:migrate
```

### Run the api with traces

```sh
pnpm nx run api:build
pnpm identity:bootstrap   # the api needs COGNITO_ISSUER and COGNITO_CLIENT_ID from .env.local
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 node --env-file=.env.local --import ./packages/runtime/dist/lifecycle.js --import ./apps/api/dist/telemetry.js apps/api/dist/main.js
```

The command loads `packages/runtime/dist/lifecycle.js` (`@teleward/runtime/lifecycle`) first (it catches SIGTERM and SIGINT while the heavy modules load, so the api drains and exits 0) and `dist/telemetry.js` second; without `OTEL_EXPORTER_OTLP_ENDPOINT` telemetry stays off. Set `AUTO_MIGRATE=true` to apply migrations on startup; the process exits if they fail. Traces appear in Grafana under Explore, Tempo, service `teleward-api`.

### Rate limit

The `/fhir` routes allow 300 requests per client per minute (`/health` is not limited). Over the limit the api answers 429 `application/problem+json` with `RateLimit` headers. Set `API_RATE_LIMIT_PER_MINUTE` to change the limit. `API_TRUST_PROXY` is the number of proxy hops whose `X-Forwarded-For` is trusted; leave it unset locally so a client cannot spoof its address, and set it to `1` behind the ALB. The counters are in memory and per api task; the WAF and ALB add the edge limit at deploy (ADR 0016).

### Integration tests on Docker

CI runs `nx affected -t integration` on Docker with no extra settings, so the Ryuk reaper stays on. Only the local Podman machine needs `DOCKER_HOST` and `TESTCONTAINERS_RYUK_DISABLED=true` as above.

### Open Grafana (Observability)

Grafana is reachable at [http://localhost:3001](http://localhost:3001) (default credentials: admin / admin). It receives traces via OTLP HTTP on port 4318 (`OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`).

### Stop

```sh
podman compose stop
```

### Reset (drop volumes)

```sh
podman compose down -v
```

## 5. Identity (Cognito on floci)

With the stack up, `pnpm identity:bootstrap` creates the local Cognito pool, groups, app client and seeded users and writes `.env.local`. `docs/runbooks/identity.md` covers the seeded users, running the web app and api, and the e2e suite.

## 6. floci probe

floci emulates the AWS services the stack uses. The probe starts nothing by itself; run floci first:

```sh
podman run -d --name floci -p 127.0.0.1:4566:4566 -p 127.0.0.1:7001-7010:7001-7010 -u root \
 --security-opt label=disable \
 -v /run/podman/podman.sock:/var/run/docker.sock docker.io/floci/floci:2.5.0
AWS_ENDPOINT_URL=http://localhost:4566 AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test \
 AWS_DEFAULT_REGION=eu-north-1 scripts/floci-probe.sh
podman rm -f floci $(podman ps -aq --filter name=floci-aws)
```

Ports bind to loopback only, so nobody on your network can reach the emulator. floci starts sibling containers (Lambda, RDS) through the mounted socket. `/run/podman/podman.sock` is the rootful socket inside the Podman machine: run the machine rootful (`podman machine stop && podman machine set --rootful && podman machine start`). On a rootless machine, mount the user socket instead (`podman machine ssh 'echo $XDG_RUNTIME_DIR'`, then `<that>/podman/podman.sock`). With Docker use `/var/run/docker.sock`. The probe refuses to run unless `AWS_ENDPOINT_URL` is exactly `http://localhost:<port>` or `http://127.0.0.1:<port>`, and passes that endpoint explicitly to every call so service-specific overrides cannot redirect it to real AWS. It deletes the queue and instance it created on any exit. `--security-opt label=disable` is needed under SELinux (the Podman machine) and has no effect elsewhere. Unset `AWS_PROFILE` if your shell sets one, or the CLI looks for that profile.

**floci trust boundary.** floci runs as root with the container engine socket mounted (needed to emulate Lambda and RDS). Ports bind to loopback only, so do not run untrusted code on the machine while it is up; stop it with `podman compose stop floci` when not needed.

## 7. Web design checks

The web app's tokens, shell and status marks are covered by unit tests, two design scans and the browser flow ([ADR 0005](../adr/0005-visual-world-and-design-tokens.md)).

```sh
pnpm nx run web:test                                         # contrast table for both themes, tokens-only check, shell and sign-out seams
.agents/skills/impeccable/scripts/impeccable detect apps/web/app    # design anti-patterns; exit 2 means findings (add --sarif for the CI format)
pnpm exec modern-web-guidance legacy-scan apps/web/app --json       # legacy web platform patterns; "totalFindings" must be 0
```

The first run of the `impeccable` launcher downloads its engine (version in `.agents/skills/impeccable/scripts/VERSION`) from GitHub Releases and verifies it against `engine-checksums.txt`; the same two scans run in `.github/workflows/design.yml`.

Preview a theme without changing the operating system: in the browser console on the signed-in page run `document.documentElement.dataset.theme = 'dark'` (or `'light'`; `delete document.documentElement.dataset.theme` returns to the system setting). The sign-in flow needs the stack and `pnpm identity:bootstrap` (see `docs/runbooks/identity.md`); with floci's hosted login the seeded `doctor`, `nurse` and `patient` users show the clinician shell twice and the no-access notice once.

## 8. Quality gates

GitHub Actions workflows are linted by zizmor (pinned in `mise.toml`) through the `zizmor` step in `hk.pkl`, which runs in `hk check --all` and the pre-commit hook. The step runs offline, so no GitHub token is needed to commit:

```sh
mise exec -- zizmor --offline --min-severity low --persona regular .github/workflows
mise exec -- hk check --all
```

CI runs the same linter online in the dedicated `zizmor` job in `.github/workflows/ci.yml`, with `GH_TOKEN` scoped to that step and `contents: read` as the only job permission. Fix every finding; dismiss one only with an inline `# zizmor: ignore[<rule>]` comment that states why it does not apply. Keep `${{ }}` expressions out of `run:`: pass them through `env:` and validate them first, as the commitlint step does for its two 40-hex SHAs.

## 9. FHIR validation

Validate the committed sample resources with the pinned HL7 validator:

```sh
bash scripts/fhir-validate.sh
```

The script downloads `validator_cli.jar` (7.0.8) to the user cache on first run, verifies its SHA-256, and validates every file under `apps/api/test/fixtures/fhir/`. Exit 0 means conformance.

After editing a GraphQL document under `apps/web/app/graphql/`, regenerate the manifest the api serves in production mode and check it is current:

```sh
pnpm graphql:persist
node scripts/persisted-operations.ts --check
```

The api runs the SQL migrations on start when `AUTO_MIGRATE=true` (the e2e target sets it). Run the end-to-end suite, including the Patients page, with the stack up and `pnpm identity:bootstrap` done:

```sh
pnpm nx run web-e2e:e2e
```

When port 3000 belongs to another process, set `E2E_API_URL` and Playwright starts the api there, for example `mise exec -- env E2E_API_URL=http://localhost:3100 pnpm nx run web-e2e:e2e`. Add `DATABASE_URL=...` in the same `env` to point the api and the booking spec at a PostgreSQL on another port (mise sets the default one and overrides a plain export).

## 10. Media path (one live Bed tile)

The media path is stream-sim (ffmpeg in a pinned container), media-gateway and the web tile ([ADR 0006](../adr/0006-media-path.md)). ffmpeg always runs from `docker.io/mwader/static-ffmpeg` pinned by digest, never from the host binary, which has no libx264. Pick your container engine once per shell (`podman` on macOS, `docker` is the default):

```sh
export CONTAINER_ENGINE=podman
```

### Run it by hand

The gateway verifies the clinician's Cognito token like the api does, so the identity stack must be up (section 5). Floci is enough; PostgreSQL is not needed.

```sh
podman compose up -d --wait floci
pnpm identity:bootstrap
pnpm nx run-many -t build -p media-gateway stream-sim
export MEDIA_INGEST_TOKEN="$(openssl rand -hex 24)"   # the producer secret, at least 32 characters
node --env-file=.env.local --import ./packages/runtime/dist/lifecycle.js --import ./apps/media-gateway/dist/telemetry.js apps/media-gateway/dist/main.js &
curl -fsS http://127.0.0.1:8090/health
node apps/stream-sim/dist/main.js &
pnpm --filter @teleward/web dev
```

Open <http://localhost:5173>, sign in as `doctor@teleward.local`, and the Rack on the Stations page shows the Bed grid; with the default `STREAM_IDS` Bed 1 is Live and the other three are Offline (section 11 runs all four). The first start pulls the ffmpeg image. Stop with `kill %1 %2` (the gateway and stream-sim stop their sockets and the ffmpeg container). Settings, all optional except the secret:

- `MEDIA_INGEST_TOKEN` (gateway, stream-sim): the producer secret, 32 to 256 characters. No default.
- `PORT` and `HOST` (gateway): the listen address, default `8090` on `127.0.0.1`. ECS sets `HOST=0.0.0.0`.
- `MEDIA_PING_INTERVAL_MS` (gateway): ping every socket, default `25000`, at most `59999` because the ALB idles out at 60 s.
- `MEDIA_MAX_VIEWERS` (gateway): default `200`; viewers beyond it get 503.
- `MEDIA_UPGRADES_PER_MINUTE` (gateway): default `120`; upgrades one client address may attempt per minute before the gateway answers 429.
- `MEDIA_TRUST_PROXY` (gateway): default `0`; the number of proxies in front, so the client address is read from `X-Forwarded-For`. Required: `1` behind the ALB. With `0` in production every client shares one upgrade rate limit, and the gateway logs a warning at startup when `NODE_ENV=production`. The AWS deploy (ADR 0016) must set it.
- `MEDIA_MAX_VIEWER_BUFFERED_BYTES` (gateway): default `8388608`; a slower viewer is closed and reconnects at the live edge.
- `GATEWAY_URL` (stream-sim): default `ws://127.0.0.1:8090`; `wss:` anywhere, `ws:` to loopback only.
- `STREAM_IDS` (stream-sim): comma-separated Stream ids, one synthetic Bed each, default `bed-1`.
- `RENDITIONS` (stream-sim): comma-separated Renditions each Bed publishes, `360p` for the grid and `720p` for Focus, default `360p,720p`. One ffmpeg container runs per Bed and Rendition.
- `CONTAINER_ENGINE` (stream-sim, tests): `podman` or `docker`, default `docker`.
- `VITE_MEDIA_GATEWAY_URL` (web): where the browser opens the viewer socket, default `ws://127.0.0.1:8090`.

### The stream-sim image

`deploy/stream-sim.Dockerfile` puts the same pinned ffmpeg next to Node for deployment (`FFMPEG_MODE=binary`). Build it the way CI builds images, with an empty package token:

```sh
NODE_AUTH_TOKEN= podman build -f deploy/stream-sim.Dockerfile --secret id=npm_token,env=NODE_AUTH_TOKEN -t teleward-stream-sim:local .
podman run --rm --entrypoint /usr/local/bin/ffmpeg teleward-stream-sim:local -hide_banner -encoders | grep libx264
```

### Tests

```sh
pnpm nx run media-gateway:integration     # real ffmpeg container -> stream-sim -> gateway -> viewers
pnpm -C apps/web-e2e exec playwright install chromium firefox webkit   # once
pnpm nx run web-e2e:e2e-media             # the live tile and the grid (section 11) in three engines
```

`web-e2e:e2e-media` starts the gateway, stream-sim and the web dev server itself, with a new producer secret on each run, and needs the floci stack and `pnpm identity:bootstrap` from above (no api, no PostgreSQL). The integration target needs only the container engine. The plain `web-e2e:e2e` target still runs Chromium against the api and skips the live tile.

### The ffmpeg fixture

`apps/media-gateway/test/fixtures/bed-3s.fmp4` is three seconds of real stream-sim output (three GOPs). Regenerate it with the same arguments as `ffmpegArgs()`, without `-re`:

```sh
podman run --rm -i docker.io/mwader/static-ffmpeg@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9 \
 -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=25 -t 3 -an -c:v libx264 -profile:v baseline -level 3.0 \
 -pix_fmt yuv420p -preset veryfast -tune zerolatency -b:v 150k -maxrate 200k -bufsize 400k -g 25 -keyint_min 25 \
 -sc_threshold 0 -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof -flush_packets 1 pipe:1 > /tmp/bed-3s.fmp4
cmp /tmp/bed-3s.fmp4 apps/media-gateway/test/fixtures/bed-3s.fmp4 && echo identical
```

## 11. Station grid and Focus switching

The Stations page shows four Beds, each live at 360p in its own warm buffer. Pointing at a Bed, or moving the keyboard onto its Focus button, preloads its 720p feed; Focus then swaps to 720p with no black frame ([ADR 0010](../adr/0010-grid-and-focus-switching.md)).

### Run four Beds

Start the stack as in section 10, then publish four Beds. Each Bed runs two ffmpeg containers (360p and 720p), so this starts eight:

```sh
export CONTAINER_ENGINE=podman
STREAM_IDS=bed-1,bed-2,bed-3,bed-4 node apps/stream-sim/dist/main.js &
```

Sign in as `doctor@teleward.local`. Use the mouse (the Focus button), or Tab to the Bed row and use the arrow keys, Home and End to move between Beds, Enter or Space to put a Bed in Focus, and Escape to leave it. Turn on reduced motion in the operating system and the 720p swap no longer fades.

Read the switch latency in the browser console after a few switches:

```js
performance.getEntriesByName('teleward:focus-switch').map((m) => Math.round(m.duration));
```

### Another worktree or stack already holds the ports

The dev server, the gateway and floci each need a free port. Pick others, and tell the identity bootstrap the web origin so the callback is registered for it:

```sh
podman run -d --name teleward-floci-alt -p 127.0.0.1:4577:4566 -u root --security-opt label=disable \
 -e AWS_DEFAULT_REGION=eu-north-1 -e FLOCI_BASE_URL=http://localhost:4577 \
 -v /run/podman/podman.sock:/var/run/docker.sock --add-host host.docker.internal:host-gateway docker.io/floci/floci:2.5.0
AWS_ENDPOINT_URL=http://localhost:4577 AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=eu-north-1 \
 WEB_ORIGIN=http://localhost:5183 pnpm identity:bootstrap
WEB_PORT=5183 pnpm nx run web-e2e:e2e-media
podman rm -f teleward-floci-alt
```

`FLOCI_BASE_URL` must name the host port: floci builds the token issuer from it, and the web app rejects an issuer that differs from `VITE_COGNITO_ISSUER`. `WEB_PORT` moves the Vite dev server and the Playwright base URL together. floci leaves its scope Lambda container (`floci-aws-teleward-pre-token-*`) behind; `podman ps` also shows other sessions' ones, so remove only the one that appeared after your bootstrap.

### Measure the switch latency

```sh
pnpm nx run web-e2e:e2e-media -- --project=media-chromium tests/focus-grid.spec.ts
```

`focus-grid.spec.ts` times 20 cold and 20 warm Focus switches per browser. A switch runs from the click event to the first 720p frame presented, read from the page's Performance timeline. Cold means nothing was preloaded; warm means the pointer rested on the Bed until its 720p feed had a frame. Each browser prints one `FOCUS_SWITCH_LATENCY {...}` line, and the HTML report attaches it as `focus-switch-latency.json`. The same run proves, per browser: all four 360p buffers decode and stay bounded over 24 s, no black frame during a swap (luminance sampled on every animation frame), the other Beds keep decoding during Focus, Reconnecting appears and recovers for a lost 360p and a lost 720p connection, the keyboard model, reduced motion, and a forced `QuotaExceededError` that is trimmed and retried without a reconnect.

Measured on 2026-12-02 by three fresh runs of the latency test (`-g latency`, all three browsers each), on an Apple silicon laptop, Podman, local loopback, four Beds, dev server. Each cell is the lowest to the highest of the three runs; each run has 20 samples per mode:

| Browser  | Cold p50      | Cold p95      | Warm p50    | Warm p95    |
| -------- | ------------- | ------------- | ----------- | ----------- |
| Chromium | 93 ms         | 94 to 96 ms   | 30 to 31 ms | 47 to 48 ms |
| Firefox  | 77 to 85 ms   | 105 to 144 ms | 13 to 14 ms | 32 to 41 ms |
| WebKit   | 109 to 112 ms | 128 to 135 ms | 31 to 38 ms | 43 to 49 ms |

Earlier runs of the same test on other days reached a Firefox cold p95 of 210 ms and a Chromium warm p95 of 60 ms, so treat the p95 as a range of about 90 to 215 ms across browsers and not as an exact value. The budgets the test asserts (warm p95 under 500 ms, cold p95 under 4000 ms) hold with a wide margin.

Local loopback has no network delay and a warm GOP cache, so these are the floor: the cold number is a connection plus the cached GOP, and a real network adds its round trips.

## 17. Public directory

The directory consumer Lambda validates `provider.upserted` events and upserts `directory_providers` ([ADR 0008](../adr/0008-public-directory-and-contract-consumer.md)). Example events live at `apps/functions/directory-consumer/examples/provider.upserted/`. `vfn-praha.json` is a contracts 0.2.0 event with the NRPZS `acknowledgement`, which the provider detail page renders as the record's licence notice. `fn-motol-minimal.json` is a 0.1.0 event without it. Tests that need PostgreSQL use Testcontainers; point it at Podman first:

```sh
export DOCKER_HOST=unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}')
export TESTCONTAINERS_RYUK_DISABLED=true
mise exec -- pnpm nx run functions:test          # validation tables, no database
mise exec -- pnpm nx run functions:integration   # ordering, redelivery and poison records on PostgreSQL 18.7
mise exec -- pnpm nx run api:integration         # migrations (including over legacy rows) and the /directory seam
mise exec -- pnpm nx run cdk:test                # synthesises the SQS, DLQ and Lambda wiring; deploys nothing
```

The end-to-end run includes the Directory SEO seam (`apps/web-e2e/tests/directory-seo.spec.ts`). It seeds rows into the database the api uses, so give it one that is yours (the stack from section 3 on `localhost:5432`, or any PostgreSQL 18) and let the api migrate it:

```sh
mise exec -- env DATABASE_URL=postgresql://teleward:teleward_local_password@localhost:5432/teleward AUTO_MIGRATE=true pnpm nx run web-e2e:e2e
```

Image build: the GitHub Packages token enters only as a BuildKit secret (never `ARG` or `ENV`):

```sh
podman build -f deploy/api.Dockerfile --secret id=npm_token,env=NODE_AUTH_TOKEN -t teleward-api:local .
```

The consumer depends on the published `@espoem/proxyloom-contracts@0.1.0`; installing it needs the package token from section 2.

## 18. Vitals and Alerts

Observations that cross a Threshold raise Alerts, stream to the browser over SSE, and reach the notifier Lambda through the outbox, EventBridge and SQS ([ADR 0009](../adr/0009-vitals-alerts-and-outbox.md)). Settings of the api:

| Variable                | Default                 | Meaning                                                                   |
| ----------------------- | ----------------------- | ------------------------------------------------------------------------- |
| `MONITORING_STATION_ID` | `icu-1`                 | The Station every Observation belongs to (lower-case slug)                |
| `MONITORING_THRESHOLDS` | built-in adult defaults | JSON array of Thresholds; a malformed value stops the api                 |
| `EVENT_BUS_NAME`        | unset                   | Starts the outbox relay against this bus; unset leaves rows in the outbox |
| `OUTBOX_POLL_MS`        | `1000`                  | How often the relay looks for unpublished rows (50 to 60000)              |

The relay uses the AWS SDK's own configuration. Locally it must reach floci, so start the api with `AWS_ENDPOINT_URL=http://localhost:4566` (the bootstrap writes it into `.env.local`) and no real AWS profile or credentials in the environment. Without that variable the SDK resolves the real EventBridge, so never set `EVENT_BUS_NAME` from a shell that holds real credentials.

Station membership. A clinician sees a Station only when their access token lists the Cognito group `station-<slug>` (for example `station-icu-1`). `pnpm identity:bootstrap` creates `station-icu-1` and adds the seeded doctor and nurse; run it again after pulling this change, and sign in again to get a token that carries the group. A clinician without the group gets 403 on the stream and on `alerts`, and cannot acknowledge (the answer is the same as for an unknown Alert).

Tests. A first run on a cold machine pulls the PostgreSQL and floci images while several suites start containers at once; if a `Hook timed out` appears in a suite that has nothing to do with Alerts, run the command again. The pipeline test starts its own floci and PostgreSQL through Testcontainers on free ports (set the Podman variables from section 3 first). It covers batches of 10, a failed entry, an unreachable bus, concurrent relays, duplicate delivery, poison messages and the dead-letter queue:

```sh
mise exec -- pnpm nx run api:integration         # SSE, replay, acknowledge, outbox pipeline on floci
mise exec -- pnpm nx run functions:test          # the notifier handler
mise exec -- pnpm nx run cdk:test                # synthesises the queue, dead-letter queue and Lambda wiring
mise exec -- pnpm graphql:persist --check        # the persisted operations manifest is current
mise exec -- pnpm nx run web:test                # the live feed, the Alerts page and the vitals panel
```

The stream is `GET /stations/:stationId/events` with the access token in an `Authorization: Bearer` header, never in the URL, and an optional `Last-Event-ID` header to resume. A client gets `retry:`, replayed events if any, then `: heartbeat` comments at most every 15 seconds. A `403` means the token lacks `user/*.read` or the `station-<slug>` group, `429` means the rate limit, and `503` means 200 streams are already open. `apps/api/test-integration/support/sse-client.ts` is a ready fetch-based reader to copy for a script; the sign-in flow of section 5 gives the token.

## 19. Booking and the WaitingRoom

A patient books a Slot, arrives and watches their position; a clinician calls the next patient ([ADR 0011](../adr/0011-booking-and-waitingroom.md)). The seeded patient account is linked to a fixed demo Patient by the api's own table `identity_patient_links` (the account's `sub` to the Patient), not by anything in the token. The bootstrap of section 5 writes the account's `sub` into `.env.local` as `E2E_PATIENT_SUB`; after the api has migrated the database, the idempotent seed creates the Patient and the link. It refuses a database that is not on this machine, and a `DATABASE_URL` with a `host`, `hostaddr` or `service` parameter:

```sh
mise exec -- env DATABASE_URL=postgresql://teleward:teleward_local_password@localhost:5432/teleward pnpm scheduling:seed
```

Run `pnpm identity:bootstrap` and then the seed again after pulling this change, and sign in again, so the token carries the `Appointment` scopes and the seed links the new `sub`. Then, in the web app (`http://localhost:5173`):

1. Sign in as the patient. The page "My appointments" holds the booking form. Errors appear after you touch a field and leave it (`:user-invalid`), and go away when the value is fixed.
2. Pick a date, then a time from the list, 1 minute to 90 days ahead. The list holds the Slots of that day in your time zone, so where the offset is not a whole half hour (Nepal, +05:45) the times read :15 and :45. The same Slot cannot be booked twice (409, "That Slot was just taken").
3. Open the appointment and press "I have arrived". The page shows your position, and updates it without a reload.
4. In a second browser sign in as the doctor (a member of `station-icu-1`), open Schedule and press "Call next patient". The patient's page says the doctor is ready, and an in-progress Encounter exists for the Appointment.

The API: `POST /appointments`, `POST /appointments/:id/waiting-room` (join), `GET /appointments/:id/waiting-room` (position snapshot), `GET /appointments/:id/waiting-room/events` (the patient's SSE stream), `GET /stations/:stationId/waiting-room`, its `/events` stream and `POST /stations/:stationId/waiting-room/call-next` (clinicians), and the FHIR `Appointment` resource under `/fhir` (search by `patient`, `date`, `status`). Every WaitingRoom stream takes the access token in an `Authorization: Bearer` header and an optional `Last-Event-ID`, as in section 18.

Tests. Both suites start PostgreSQL through Testcontainers on free ports (set the Podman variables from section 3 first):

```sh
mise exec -- pnpm nx run api:integration   # booking, double booking, join, ordering, concurrent call next, SSE replay
mise exec -- pnpm nx run web:test          # the form, the sagas, the patient and Schedule pages
mise exec -- env DATABASE_URL=postgresql://teleward:teleward_local_password@localhost:5432/teleward AUTO_MIGRATE=true pnpm nx run web-e2e:e2e   # booking.spec.ts: validation, position, call next
```

The e2e spec closes every open Appointment of `icu-1` in the database it runs against, so use the local database only.

## 20. Kubernetes on kind

The Helm chart, Gateway API routes, image build and smoke checks have their own runbook: [kubernetes.md](kubernetes.md). The short form, after `mise install`:

```sh
mise exec -- bash scripts/k8s-validate.sh            # lint, template and kubeconform every values file
# Build the four images (Podman locally, Docker in CI), then see kubernetes.md §4 for the exact kind commands.
```

It uses `KIND_EXPERIMENTAL_PROVIDER=podman` on macOS and the same commands with Docker in CI. The EKS path is runbook-only; nothing here touches AWS.

## 21. AI triage assistant

The assistant ([ADR 0014](../adr/0014-ai-triage-assistant.md)) runs on OpenRouter's free models. Tests and CI use a recorded stub and never call OpenRouter.

### Key

The key lives in the macOS Keychain item `openrouter-key` and reaches the api only as `OPENROUTER_API_KEY` in its environment. Add the item once (the command asks for the value, so it never enters your shell history), then copy the `OPENROUTER_API_KEY` line of `mise.local.toml.example` into your git-ignored `mise.local.toml`:

```sh
security add-generic-password -s openrouter-key -a "$USER" -w
```

Without a key the Schedule page's assistant says it is switched off. With a key the api also needs `TRIAGE_PROPOSAL_SECRET` (32 to 256 printable characters) and refuses to start without it; the `mise.local.toml.example` line holds a local development default that is not a secret. Settings, all optional: `TRIAGE_MODELS` (comma separated `:free` ids, no spaces), `TRIAGE_PER_MINUTE` (default 20; counted per api task, so N tasks allow up to N times that), `TRIAGE_DAILY_CAP` (default 50, per login and UTC day, kept in PostgreSQL), `TRIAGE_IDLE_TIMEOUT_MS` (default 20000), `TRIAGE_TOTAL_TIMEOUT_MS` (default 120000), `TRIAGE_PROPOSAL_TTL_MS` (default 900000), `OPENROUTER_BASE_URL` (https, or http to this machine).

### Check the model ids (no key needed)

A model qualifies when its id ends in `:free` and it lists `tools` and `tool_choice` among its supported parameters:

```sh
curl -s https://openrouter.ai/api/v1/models | jq -r '.data[] | select((.id | endswith(":free")) and (.supported_parameters | index("tools")) and (.supported_parameters | index("tool_choice"))) | .id'
```

### Triage tests

```sh
mise exec -- pnpm nx run api:integration   # includes triage.spec.ts: stream, tools, fallback, injection, limits on PostgreSQL
mise exec -- pnpm nx run web:test          # the panel, its quota states in Czech and English
mise exec -- pnpm nx run scheduling-protocol:test
```

The end-to-end spec `apps/web-e2e/tests/triage.spec.ts` starts the stub itself and points the api at it (the api's own `OPENROUTER_API_KEY` is replaced with a placeholder), so it needs the same stack as `booking.spec.ts` and a fresh api: stop any api already on the e2e port, or an existing one is reused with its real key. `E2E_OPENROUTER_STUB_PORT` moves the stub (default 4610).

### Run the stub by hand

```sh
mise exec -- env E2E_OPENROUTER_STUB_PORT=4611 node apps/api/test-integration/support/openrouter-stub.ts
```

Then start the api against it, in a second terminal, from the repository root with the stack of section 3 up (`.env.local` holds the `COGNITO_*` settings). `TRIAGE_PROPOSAL_SECRET` is part of the line: with a key and no secret the api refuses to start. Build it first with `mise exec -- pnpm nx run api:build`.

```sh
mise exec -- env OPENROUTER_API_KEY=placeholder-key TRIAGE_PROPOSAL_SECRET=local-development-proposal-secret-0000 OPENROUTER_BASE_URL=http://127.0.0.1:4611/api/v1 PORT=3100 AUTO_MIGRATE=true node --env-file=.env.local --import ./packages/runtime/dist/lifecycle.js --import ./apps/api/dist/telemetry.js apps/api/dist/main.js
```

`AUTO_MIGRATE=true` applies the migrations to the database in `DATABASE_URL`: point it at a database of your own (add `DATABASE_URL=...` to the `env` words) when other branches share the local one.

### Record the fixtures again

`apps/api/test/fixtures/openrouter` holds three recordings: a stream that ends in a tool call, the stream after the tool result and a 429 body. Re-record with a streaming `chat/completions` request to a `:free` model (tools declared; the key from the Keychain through the environment, never printed), save the body, replace the Appointment id with `{{appointmentId}}` and remove user ids. Keep the number of live calls to a handful.

## 22. Web Vitals, the end-to-end trace and Lighthouse budgets

[ADR 0013](../adr/0013-web-vitals-and-end-to-end-trace.md). The web app reports real-user Web Vitals and spans through the api's `/rum` endpoint to the Grafana LGTM collector; one trace follows an Alert acknowledgement from the click to the notifier.

| Variable                        | Where | Default | Meaning                                                                                      |
| ------------------------------- | ----- | ------- | -------------------------------------------------------------------------------------------- |
| `VITE_RUM_SAMPLE_RATE`          | web   | `1`     | Share of page loads that report (0 turns RUM off; the build bakes the value in)              |
| `VITE_RUM_PATH`                 | web   | `/rum`  | Same-origin path of the api's RUM endpoint                                                   |
| `OTEL_EXPORTER_OTLP_ENDPOINT`   | api   | unset   | Collector the api exports to and forwards `/rum` to; unset accepts and drops browser reports |
| `API_RUM_RATE_LIMIT_PER_MINUTE` | api   | `600`   | Requests per client per minute on `/rum`                                                     |

### Web Vitals in Grafana

```sh
podman compose up -d --wait                     # postgres, floci and Grafana LGTM (the dashboard is provisioned from deploy/grafana)
pnpm identity:bootstrap
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 AUTO_MIGRATE=true pnpm -C apps/web-e2e exec playwright test tests/telemetry.spec.ts --project=chromium
pnpm rum:p75                                    # p75 LCP, INP and CLS per route, from the same query as the dashboard
```

Open `http://127.0.0.1:3001/d/teleward-web-vitals` for the dashboard "Teleward Web Vitals (p75 per route)". The LGTM container loads it when it starts; after editing `deploy/grafana/dashboards/web-vitals.json`, run `podman restart teleward-otel-lgtm` (a running Grafana did not pick up a file that was added after it started). `pnpm rum:p75` exits 1 when no report has arrived yet (reports leave when a page is hidden or after 30 s). It refuses a Grafana URL that is not on `localhost` or `127.0.0.1`.

In production the `/rum` rate limit (600 requests a minute per client, `API_RUM_RATE_LIMIT_PER_MINUTE`; a site behind one NAT shares one bucket) keys on the client address the api resolves from `API_TRUST_PROXY`, the number of proxy hops in front of it. The assumed topologies (ADR 0013): ECS Express, ALB to api, `API_TRUST_PROXY=1`; Kubernetes with Envoy Gateway behind an NLB (or kind), `1` (the chart's `config.apiTrustProxyHops`); an ALB in front of Envoy (ALB to Envoy to api), `2`. With the default `0` all visitors share the load balancer's address and one bucket and reports are dropped with `429`; a value that is too high lets a client choose its own address. The api warns at start when `NODE_ENV=production` and the value is `0`. The Helm chart routes `/rum` to the api; set `config.otlpEndpoint` and `networkPolicy.egress.collectorCidr` to forward it to a collector. A refused batch is counted in `teleward.rum.rejected{reason}` and logged once a minute per reason.

### The end-to-end trace

```sh
mise exec -- env DOCKER_HOST="unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}')" TESTCONTAINERS_RYUK_DISABLED=true pnpm -C apps/api exec vitest run --config vitest.integration.config.mts test-integration/end-to-end-trace.spec.ts
```

The seam test uses PostgreSQL and floci in containers and asserts one trace id across a stand-in click, the api, the relay and the notifier handler (run inside the api's process). The real browser hop is `apps/web-e2e/tests/telemetry.spec.ts` (the Playwright command above), not the seam test. The Lambda's own export is `pnpm -C apps/functions exec vitest run --config vitest.config.mts`, which runs the handler against an OTLP receiver. In Grafana, Explore, Tempo, query `{ name = "click acknowledge-alert" }` after the Playwright run above: the trace shows `teleward-web` and `teleward-api` spans.

The directory consumer continues the trace of proxyloom: `pnpm -C apps/functions exec vitest run --config vitest.config.mts src/directory-consumer/trace.spec.ts` feeds a `provider.upserted` event with a `traceparent` to the consumer and asserts that its `provider.upsert` span has the incoming trace id and the incoming span as its parent, so a crawl's trace ends in the read model. A missing or malformed `traceparent` starts a new trace instead.

### Lighthouse budgets

```sh
podman compose up -d --wait postgres
export DATABASE_URL=postgresql://teleward:teleward_local_password@localhost:5432/teleward
pnpm nx run api:migrate
podman exec -i teleward-postgres psql -U teleward -d teleward -v ON_ERROR_STOP=1 < lighthouse/seed-directory.sql
pnpm nx run api:build                         # lighthouse/serve.sh runs apps/api/dist/main.js
VITE_RUM_SAMPLE_RATE=0 pnpm nx run web:build    # the production build, with RUM off
pnpm lighthouse                                  # median of 3 runs on 4 pages: LCP <= 1500 ms on /, 800 ms on the Directory; CLS <= 0.02; TBT <= 100 ms
pnpm lighthouse:summary                          # LCP, CLS and TBT of every run and the median per page (CI prints the same)
```

`lhci` needs a Chrome: set `CHROME_PATH` to one (for example the Chromium Playwright installed). To see the gate fail, lower a budget for one run: `LHCI_LCP_MS=1 pnpm lighthouse` exits 1. Reports are written to `.lighthouseci/` (git-ignored).

### Real AWS (ADR 0016)

The steps are in ADR 0013, "Real-AWS check".

## 23. Patient webcam consultation

A patient shares their webcam during an in-progress consultation and the doctor's Station grid plays it as a "Patient webcam" tile ([ADR 0015](../adr/0015-patient-webcam-stream.md)). The gateway re-encodes every upload with ffmpeg in the pinned container, so a container engine is needed (`CONTAINER_ENGINE=podman` on macOS). Unlike section 10 the gateway asks the api who may upload and watch, so the api and PostgreSQL run too.

### Run the webcam by hand

```sh
export CONTAINER_ENGINE=podman
podman compose up -d --wait postgres floci
pnpm identity:bootstrap
pnpm nx run-many -t build -p api media-gateway
```

Start the api, the gateway and the web app, each in its own terminal (the api migrates the database on start):

```sh
AUTO_MIGRATE=true node --env-file=.env.local --import ./packages/runtime/dist/lifecycle.js --import ./apps/api/dist/telemetry.js apps/api/dist/main.js
MEDIA_API_URL=http://localhost:3000 MEDIA_INGEST_TOKEN="$(openssl rand -hex 24)" node --env-file=.env.local --import ./packages/runtime/dist/lifecycle.js --import ./apps/media-gateway/dist/telemetry.js apps/media-gateway/dist/main.js
pnpm --filter @teleward/web dev
```

Open <http://localhost:5173> in two browsers. Run `pnpm scheduling:seed` once so the patient account is linked to the demo Patient. As `patient@teleward.local`, book a slot, open the appointment and press "I have arrived". As `doctor@teleward.local`, open Schedule and press "Call next patient". The doctor's Stations page then shows a "Waiting for patient camera" tile. On the patient's appointment page press "Open the consultation", then "Share my camera" and allow the camera. The tile turns Live. Stop sharing, unplug the camera or close the consultation and the tile and the patient page say so.

Settings of the gateway, all optional:

- `MEDIA_API_URL`: the api the gateway asks who may upload and watch (`https:` anywhere, `http:` only to loopback). Default `http://127.0.0.1:3000`, the local api; set it for any other address.
- `MEDIA_CONSULTATION_CHECK_MS`: how often the api is asked again, default `10000`; a finished consultation closes within it.
- `MEDIA_MAX_UPLOADS` (default `8`), `MEDIA_MAX_UPLOAD_CHUNK_BYTES` (default `262144`), `MEDIA_MAX_UPLOAD_KBPS` (default `3000`), `MEDIA_UPLOAD_FIRST_FRAGMENT_MS` (default `20000`), `MEDIA_UPLOAD_STALL_MS` (default `10000`): the bounds of an upload.
- `MEDIA_UPLOAD_FIRST_BYTES_MS` (default `10000`): a socket that has not sent twelve bytes by then is closed with 1008. `MEDIA_UPLOAD_MAX_FRAGMENTS_PER_SECOND` (default `3`, averaged over 5 s; real time is 1): more closes the upload with 1008 `too fast`. `MEDIA_UPLOAD_MAX_SECONDS` (default `14400`): an upload connection older than this is closed with 1008 and the patient's page reconnects; ffmpeg also gets it as `-t`.
- `MEDIA_UPLOAD_CLOSE_GRACE_MS` (default `2000`): when the gateway closes an upload (a newer upload replaced it, the consultation ended, a limit was hit) the transcoder stops and the upload slot is free at once; the socket is terminated after this grace if the client sends no close frame.
- `MEDIA_API_ALLOW_SERVICE_HTTP` (default `false`): allows `MEDIA_API_URL` to be plain `http://<service>:<port>` (a single-label Service name). The Helm chart sets it, because the hop stays inside the namespace behind a NetworkPolicy; any dotted host still needs `https:`.
- `MEDIA_SHUTDOWN_TRANSCODER_MS` (default `5000`): on SIGTERM the gateway waits this long for the transcoders, then logs what is left and exits. Each container is removed with a 5 s `rm --force`; a failure or timeout is logged.
- `MEDIA_PREPULL_IMAGE` (default `true`): in container mode the gateway listens first, then checks for the pinned ffmpeg image and pulls it (5 minute cap, logged before and after). `/health` stays 200 and `/ready` answers 503, and upload upgrades are refused with 503, until the check ends; a failed pull is logged and the gateway then becomes ready anyway. Set `false` where the image is baked in. In `binary` mode there is nothing to pull.
- The ffmpeg container runs as `65534:65534` with no network, no capabilities, a read-only root, 512 MiB of memory (swap equal), 64 processes and one CPU; stream-sim's containers keep no memory or CPU limit. `stop()` sends SIGKILL, not SIGTERM: the process reads untrusted bytes and has nothing to flush.
- The web app: `VITE_WEBCAM_RECONNECT_ATTEMPTS` (default `6`) and `VITE_WEBCAM_RECONNECT_MAX_DELAY_MS` (default `8000`) set how long a dropped upload is retried (backoff from 500 ms; about 30 s by default) before the patient sees "failed". A page opened in a second tab or device takes the upload over (close code 4003) and the first page stops with "sharing from another tab or device".
- `FFMPEG_MODE` (`container`, or `binary` for the deployed image) and `CONTAINER_ENGINE` (`podman` or `docker`).

### Webcam tests

```sh
pnpm nx run api:integration                 # the consultation access routes and the IDOR table
pnpm nx run media-gateway:integration       # real ffmpeg container; a fixture of each container
pnpm -C apps/web-e2e exec playwright install chromium firefox webkit   # once
pnpm nx run web-e2e:e2e-webcam              # fake camera: sharing, the tile plays, denied, no camera, camera lost
```

`web-e2e:e2e-webcam` starts the api, the gateway and the web dev server itself and needs the stack above and `pnpm identity:bootstrap`. `E2E_GATEWAY_PORT` moves the gateway, `E2E_API_URL` the api and `WEB_PORT` the web app. Chromium uses `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream`; Firefox uses `media.navigator.streams.fake` and `media.navigator.permission.disabled`. WebKit has no fake camera, so there the doctor watches in WebKit and the patient shares from Chromium.

### The webcam fixtures

`apps/media-gateway/test/fixtures/webcam-avc1.mp4`, `webcam-vp8.webm` and `webcam-plain.mp4` are about 50 KB each. They were made with the container ffmpeg:

```sh
export CONTAINER_ENGINE=podman
mkdir -p /tmp/webcam-fixtures
podman run --rm -i docker.io/mwader/static-ffmpeg@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9 \
 -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=25 -t 3 -an -c:v libx264 -profile:v high -b:v 120k -pix_fmt yuv420p \
 -frag_duration 500000 -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof pipe:1 > /tmp/webcam-fixtures/webcam-avc1.mp4
podman run --rm -i docker.io/mwader/static-ffmpeg@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9 \
 -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=25 -t 3 -an -c:v libvpx -b:v 120k -f webm pipe:1 > /tmp/webcam-fixtures/webcam-vp8.webm
ls -l /tmp/webcam-fixtures
```

The output is close to the committed files in size but not byte-identical; the gateway integration test plays the committed files. `webcam-plain.mp4` is the same picture as a non-fragmented MP4 with `moov` first.

## 24. Evidence: regenerate the README numbers

[ADR 0017](../adr/0017-regenerated-evidence.md). The measured numbers in the README come from `docs/evidence/measurements.json`, and each table value is computed from the committed samples next to it (`focus-latency-<source>-samples.json`, `lighthouse-<source>-runs.json`); nothing is typed into the README by hand. Run every command from the repository root. Check that the README and the data still agree, and check every relative link of the Markdown:

```sh
node scripts/evidence.ts check          # exit 1 and "stale: ..." when the README, the data and the samples disagree
node scripts/doc-links.ts               # exit 1 and each broken link or anchor, for every Markdown file git tracks or would add
pnpm -C scripts exec vitest run --config vitest.config.mts evidence doc-links docs-index
```

Refresh the Focus switch latency (needs floci and the identity bootstrap of section 5; the Beds start by themselves. Three browsers take 10 to 25 minutes; use free ports, `WEB_PORT` and the floci port of section 11, when another worktree holds the defaults, and run a browser alone with `-- -g latency --project=media-<browser>` when the machine is loaded). `--source` says where the run happened (`local` or `ci`). The test prints every sample as a `FOCUS_SWITCH_SAMPLES` line; `evidence.ts focus` commits them as `docs/evidence/focus-latency-<source>-samples.json` and computes the percentiles from them. A browser that cannot be measured is recorded with `--missing webkit:reason`, and the README then shows "not measured (reason)" for it:

```sh
export TMPDIR="${TMPDIR:-/tmp}"
pnpm nx run web-e2e:e2e-media --output-style=static -- -g latency 2>&1 | tee "$TMPDIR/focus.log"
node scripts/evidence.ts focus "$TMPDIR/focus.log" --source local --note "Podman, local loopback, four Beds, dev server"
node scripts/evidence.ts render
```

To record the CI numbers, save the log of the `live tile` job (`gh run view --log --job <id> > <file>`) and run `node scripts/evidence.ts focus <file> --source ci --environment "GitHub-hosted ubuntu-latest runner, CI run <id> on commit <sha>, job live tile"`, then `render`.

Refresh the Lighthouse numbers (the steps of section 22, "Lighthouse budgets", then):

```sh
pnpm lighthouse
node scripts/evidence.ts lighthouse .lighthouseci --source local
node scripts/evidence.ts render
```

The committed Lighthouse numbers are the CI ones; this local refresh has not been run for them (the compose container `teleward-postgres` of another worktree held its name when it was tried), so its commands are the ones of section 22 plus `render`, not a tested recipe. To record the CI numbers, download the `lighthouse-reports` artifact of a green `lighthouse` job (it expires after seven days) and run `node scripts/evidence.ts lighthouse <dir> --source ci --environment "GitHub-hosted ubuntu-latest runner, CI run <id> on commit <sha>"`, then `render`. The script reads the date from the clock (`--date YYYY-MM-DD` overrides it) and the machine from the operating system (`--environment` overrides it; `--note` appends). Commit `measurements.json`, the `*-samples.json` or `*-runs.json` file and `README.md` together.

Production numbers stay "after the first deploy" until [production.md](production.md) step 9 has run against a real deploy. Then add the p75 per route from `pnpm rum:p75` (or the Grafana dashboard of the deployed stack) with its date, and extend the schema in `scripts/evidence.ts` so the README can show it.
