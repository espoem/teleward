# 12. Kubernetes and ECS Express

- Status: accepted
- Date: 2026-12-02

## Context

Ticket 17 deploys teleward to ECS Express Mode in eu-north-1: web, api and media-gateway share one
ALB, RDS PostgreSQL 18.7 holds the data, and Cognito owns identity. Ticket 18 must demonstrate the
same system on Kubernetes without paying for a cluster. Issue 16 resolved the scope: a Helm chart per
repo, deployed to kind locally and in a CI smoke job, with EKS as a runbook only. Issue 18 proved that
the Express ALB keeps WebSocket and SSE connections alive only while traffic is under 60 seconds of
idleness, so the services send pings (WS 25 s) and heartbeats (SSE 15 s).

## Decision

**Keep ECS Express as the deployed path; add Kubernetes as a demonstrated, disposable path.** The
chart in `deploy/helm/teleward` runs on kind (Docker in CI, Podman locally) and has an EKS values
profile with a runbook, but no pipeline ever creates an EKS cluster. The reasons:

- ECS Express costs nothing while idle, gives one shared ALB and already passed the WebSocket probe
  (36 echoes over 362 s). Its 60 s idle timeout is handled in the application, so no proxy change is
  needed. It is the cheapest way to keep a public demo alive.
- An EKS control plane costs 0.10 USD per hour (about 72 USD per month) whether or not a pod runs.
  Automatically creating one for every pull request would turn a demonstration into a standing bill.
- kind runs on the CI runner's Docker Engine and on the owner's rootless Podman. It proves the chart,
  Gateway API routes and the public seams without AWS credentials.

**Web image.** React Router 8 framework mode is server-rendered: the Directory loaders, `robots.txt` and
the sitemap are server routes, and several route modules export `HydrateFallback`. Setting `ssr: false`
to obtain a static SPA build fails with seven route-export errors (verified with `pnpm nx build web`),
so the image serves the production build with the pinned `@react-router/serve` 8.5.3 package on a
pinned non-root `node:26-slim` base. This is the smallest server that can run the build unchanged; it
needs no application route or loader edit. The liveness and readiness probes are TCP socket checks.

**Migrations: a Helm hook Job, not an initContainer.** A Job runs once per install or upgrade as a
`pre-install,pre-upgrade` hook with a negative weight, and `helm install --wait --wait-for-jobs`
blocks the rollout on it. An initContainer would run in every api replica (and again on every pod
restart), multiplying the same Drizzle journal even though `migrate()` serializes writers with an
advisory lock. The Job carries the same image and migrations path as the api, and is deleted after it
succeeds.

**Gateway API timeouts.** Envoy Gateway v1.10.0 is installed from its pinned OCI chart; the bundled
Gateway API CRDs are v1.6.1 (experimental channel), and `gateway.envoyproxy.io/v1alpha1` policies come
from the same release. A chart-owned `GatewayClass` named `teleward-eg` avoids colliding with the
`eg` class Envoy Gateway installs. `HTTPRoute` rules for SSE (`/stations`) and WebSocket (`/streams`,
`/ingest`) set `timeouts.backendRequest: 0s`; a `BackendTrafficPolicy` targeting both routes sets
`timeout.http.requestTimeout: 0s`, `streamIdleTimeout: 3600s` and `maxStreamDuration: 0s`. The
policy value wins over the HTTPRoute fallback, so a quiet stream is not cut off by Envoy's default
one-hour idle timer, while the application heartbeats keep intermediaries warm. On ECS Express the
ALB's 60 s idle timeout cannot be changed from the service, which is why the pings there are a
protocol requirement rather than a proxy setting.

**Secrets.** Production values contain only Secret names and keys. The local profile creates
dev-only Secrets from values whose names say `local.devSecrets`; those values are committed fake
credentials for a throwaway kind cluster. The CI smoke test uses a generated RSA key pair and a
local-only JWKS fixture to sign one short-lived access token, so it exercises the api's real SSE
handler without weakening authorization or embedding a token in the repository.

## Consequences

- Two deployment descriptions to keep in step: the CDK stack (ticket 17) and this chart. Both use the
  same images and the same ports, so drift is limited to infrastructure.
- The `web` image depends on `@react-router/serve` tracking the React Router version; Renovate keeps
  both at 8.5.3.
- The EKS path is documented, not executed. Costs in the runbook are estimates; the owner checks the
  Pricing API before any manual deploy.
- The smoke issuer and dev Secrets exist only when `smoke.enabled` or `local.enabled` is true; the
  EKS profile renders neither.
