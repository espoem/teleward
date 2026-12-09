# 12. Kubernetes and ECS Express

- Status: accepted
- Date: 2026-12-02

## Context

This slice deploys teleward to ECS Express Mode in eu-north-1: web, api and media-gateway share one
ALB, RDS PostgreSQL 18.7 holds the data, and Cognito owns identity. The Kubernetes slice must demonstrate the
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
`timeout.http.requestTimeout: 0s`, `streamIdleTimeout: 3600s` and `maxStreamDuration: 0s`. A set
`HTTPRoute.timeouts.backendRequest` (here `0s`) wins over the `BackendTrafficPolicy.requestTimeout`;
the policy's `streamIdleTimeout` and `maxStreamDuration` still apply, so a quiet stream is not cut
off by Envoy's default one-hour idle timer while the application heartbeats keep intermediaries
warm. On ECS Express the ALB's 60 s idle timeout cannot be changed from the service, which is why
the pings there are a protocol requirement rather than a proxy setting.

**TLS on EKS.** The local profile stays HTTP. `values-eks.yaml` enables a second Gateway listener on
443 with a `certificateRefs` Secret and an `HTTPRoute` that redirects the HTTP listener to HTTPS;
the routes attached to the HTTPS listener add `Strict-Transport-Security`. The chart fails to render
when TLS is enabled without a Secret name. Runbook §7 documents creating the Secret with cert-manager
or importing an ACM/Let's Encrypt certificate, so bearer tokens and patient streams never cross the
public NLB in clear text.

**Network isolation.** `networkPolicy.enabled` defaults on. The release namespace gets a default-deny for
ingress and for egress, then one allow per client/server pair. A pair needs two rules, egress on the client
and ingress on the server; the chart renders both, and `scripts/k8s-policy-check.ts` (run by
`k8s-validate.sh` for the local, smoke and EKS renders) parses every rendered policy and fails on a missing
or an extra flow, on a rule without ports, and on a gateway peer that splits its namespace and pod selectors
into two OR items. The Envoy proxy peer is one `from` item that ANDs `kubernetes.io/metadata.name:
envoy-gateway-system` with the proxy labels `owning-gateway-name: teleward` and `owning-gateway-namespace`.
Two defects the first version had, both found only by a live run, are the reason for the full matrix: the
web server calls the api (`DIRECTORY_API_URL`, so `/en/directory` answered 503) and media-gateway fetches the
JWKS of `COGNITO_ISSUER`, which is floci in the local profile.

| Client                | Server                | Port           | Why                                                         | Profiles |
| --------------------- | --------------------- | -------------- | ----------------------------------------------------------- | -------- |
| Envoy proxy (Gateway) | web                   | 3000           | pages                                                       | all      |
| Envoy proxy (Gateway) | api                   | 3000           | REST, GraphQL, SSE                                          | all      |
| Envoy proxy (Gateway) | media-gateway         | 8090           | WebSocket viewers                                           | all      |
| web                   | api                   | 3000           | `DIRECTORY_API_URL`, the server-side Directory fetch        | all      |
| stream-sim            | media-gateway         | 8090           | local media producer (`GATEWAY_URL`)                        | local    |
| api                   | postgres              | 5432           | `DATABASE_URL`                                              | local    |
| migration Job         | postgres              | 5432           | `DATABASE_URL`                                              | local    |
| api                   | floci                 | 4566           | `COGNITO_ISSUER` JWKS                                       | local    |
| media-gateway         | floci                 | 4566           | `COGNITO_ISSUER` JWKS                                       | local    |
| api, media-gateway    | smoke issuer          | 8080           | JWKS of the smoke fixture                                   | smoke    |
| api, migration Job    | RDS CIDR              | 5432           | `DATABASE_URL`, `networkPolicy.egress.databaseCidr`         | EKS      |
| api, media-gateway    | 0.0.0.0/0             | 443            | Cognito JWKS and AWS APIs, `networkPolicy.egress.httpsCidr` | EKS      |
| every pod             | CoreDNS (kube-system) | 53 UDP and TCP | Service names                                               | all      |

Everything else is denied, including egress from web beyond the api and from stream-sim beyond
media-gateway. Cognito and the AWS endpoints have no stable addresses, so the EKS profile opens 443 to
0.0.0.0/0 for the api and media-gateway only; the RDS CIDR defaults to eksctl's VPC CIDR
(192.168.0.0/16, pinned in `cluster.yaml`) and should be narrowed to the database subnets. The chart sets
neither `EVENT_BUS_NAME` nor `OTEL_EXPORTER_OTLP_ENDPOINT`, so the api needs no egress for the outbox relay or
a collector; a profile that sets them must extend the matrix. Kubelet probes come from the node and are not
subject to the policies. The migration Job is a pre-install hook, so on a first install it runs before any
policy exists; its egress rule is exercised by `helm upgrade`.

Enforcement is the CNI's job. kind 0.33.0's kindnet enforces NetworkPolicy. On EKS the managed vpc-cni addon
does so only with `enableNetworkPolicy: "true"` in its configuration, which `deploy/eks/cluster.yaml` sets
and `scripts/k8s-eks-config.ts` asserts; it is off by default, so without it the policies would be accepted
and ignored.

**Local dependencies and Helm hooks.** PostgreSQL, floci and the dev Secrets are `pre-install` hooks
at weight −10 so they exist before the `pre-install` migration Job at weight −5. Helm creates normal
resources only after every pre-install hook has finished, so the database cannot be a normal
resource while the migration stays a pre-install hook; the Job's initContainer waits for readiness
once PostgreSQL is being created. The local dependencies are install-only: `helm upgrade` leaves
PostgreSQL and floci running (no upgrade-time database outage) and does not update changed dev Secret
values. Helm does not delete hook resources on uninstall, so runbook §6 removes the StatefulSet, PVC,
floci Deployment, Services and Secrets explicitly.

**Secrets.** Production values contain only Secret names and keys. The local profile creates
dev-only Secrets from values whose names say `local.devSecrets`; those values are committed fake
credentials for a throwaway kind cluster. The CI smoke test uses a generated RSA key pair and a
local-only JWKS fixture to sign one short-lived access token, so it exercises the api's real SSE
handler without weakening authorization or embedding a token in the repository.

## Consequences

- Two deployment descriptions to keep in step: the CDK stack (the deploy slice, ADR 0016) and this chart. Both are
  intended to use the same images and ports, so drift is limited to infrastructure. The deploy slice fills
  the `@sha256:REPLACE_WITH_MULTIARCH_DIGEST` placeholders in `values-eks.yaml` when it publishes the
  multi-arch images; until then the chart refuses to render that profile (`templates/guards.yaml`) and
  the owner note in the file points to the deploy slice.
- The `web` image depends on `@react-router/serve` tracking the React Router version; Renovate keeps
  both at 8.5.3.
- The EKS path is documented, not executed. Costs in the runbook are estimates; the owner checks the
  Pricing API before any manual deploy.
- kind's kindnet enforces NetworkPolicy, so the local smoke proves the default-deny and the allows,
  including web to api through `/en/directory`. EKS enforces them only with the vpc-cni setting above;
  no second CNI is installed in CI.
- The Gateway also routes `/appointments` (the patient WaitingRoom SSE of ADR 0011) with no request deadline.
- The smoke issuer and dev Secrets exist only when `smoke.enabled` or `local.enabled` is true; the
  EKS profile renders neither.
