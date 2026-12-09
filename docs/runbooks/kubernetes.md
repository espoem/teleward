# Kubernetes runbook

The Helm chart in `deploy/helm/teleward` deploys web, api, media-gateway, stream-sim and, in the local
profile, PostgreSQL 18.7 and floci (Cognito included). Envoy Gateway is the entry point. The chart is
proven on kind; EKS is documented here but is never created by CI. See [ADR 0012](../adr/0012-kubernetes-and-ecs-express.md) for the choice against ECS Express.

## 1. Pinned tools

`mise.toml` pins kind 0.33.0, Helm 4.3.2, kubeconform 0.8.0, kubectl 1.37.2 (the kind node image is
Kubernetes 1.37.0, two patches behind, within kubectl's supported skew) and eksctl 0.231.0. Envoy Gateway is installed at v1.10.0 from its OCI chart, which
bundles the Gateway API v1.6.1 CRDs. The kubeconform JSON schema is pinned to commit
`e62c03bd5a52fd34ff6ac28d083e2a300e0ae7c1` of `yannh/kubernetes-json-schema`, path `v1.37.0-standalone`.

```sh
export MISE_EXEC_AUTO_INSTALL=0
mise install
mise exec -- kind version
mise exec -- helm version --short
mise exec -- kubeconform -v
```

## 2. Validate the chart (no cluster required)

This is the exact gate CI runs before creating a cluster; it lints and templates all three values files
and validates the rendered core resources against the pinned schema.

```sh
mise exec -- bash scripts/k8s-validate.sh
# 1 chart(s) linted, 0 chart(s) failed for each profile; 0 Invalid, 0 Errors.
```

Gateway API and Envoy Gateway custom resources are skipped by kubeconform because it has no schema for
them; installing Envoy Gateway in kind validates those CRDs server-side.

## 3. Build the images

Every Dockerfile is multi-stage, uses a pinned multi-arch `node:26-slim` digest, installs production
dependencies from the lockfile, and runs as uid 1001. `web` serves the React Router production build
with the pinned `@react-router/serve` 8.5.3; `media-gateway` and `api` expose `/health`; `stream-sim`
has an `ffmpeg` process probe. Each image also carries a Docker `HEALTHCHECK`. Podman warns that it
ignores `HEALTHCHECK` for OCI-format images; the Kubernetes probes are authoritative in both engines.

On macOS with Podman, `mise exec` supplies the token from `mise.local.toml` to the build only (as a BuildKit
secret, never an image layer):

```sh
export MISE_EXEC_AUTO_INSTALL=0
for service in api web media-gateway stream-sim; do
  mise exec -- podman build -f "deploy/${service}.Dockerfile" \
    --secret id=npm_token,env=NODE_AUTH_TOKEN \
    -t "teleward-${service}:local" .
done
```

On Docker, replace `podman build` with `docker build`. The secret must be able to read `@espoem`
packages from GitHub Packages: the workspace lockfile requires `@espoem/proxyloom-contracts`, so an
unauthenticated build fails at `pnpm fetch`.

## 4. Local cluster with Podman (KIND_EXPERIMENTAL_PROVIDER=podman)

Rootless Podman on macOS needs the in-VM socket mounted into the kind node so floci can emulate
Lambda. All paths below stay inside the worktree; `.smoke/` is git-ignored.

```sh
export KIND_EXPERIMENTAL_PROVIDER=podman
export CLUSTER_NAME=teleward
DOCKER_SOCKET=$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}')
mkdir -p .smoke/bin
sed "s#/var/run/docker.sock#${DOCKER_SOCKET}#" deploy/kind.yaml > .smoke/kind.yaml
kind create cluster --name "$CLUSTER_NAME" --config .smoke/kind.yaml \
  --image kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5
# `kind load docker-image` calls `docker image inspect` even with the Podman provider. Give it a shim.
printf '#!/bin/sh\nexec podman "$@"\n' > .smoke/bin/docker
chmod +x .smoke/bin/docker
export PATH="$PWD/.smoke/bin:$PATH"
for service in api web media-gateway stream-sim; do
  kind load docker-image "localhost/teleward-${service}:local" --name "$CLUSTER_NAME"
done
helm install eg oci://docker.io/envoyproxy/gateway-helm --version v1.10.0 \
  --namespace envoy-gateway-system --create-namespace --wait --timeout 5m
node scripts/k8s-smoke.ts init
helm install teleward deploy/helm/teleward \
  --namespace teleward --create-namespace \
  --values deploy/helm/teleward/values-local.yaml \
  --set smoke.enabled=true \
  --set-file smoke.jwks=.smoke/jwks.json \
  --set config.cognitoIssuer=http://issuer:8080/teleward-smoke \
  --set config.cognitoClientId=teleward-smoke \
  --set local.floci.socketPath="$DOCKER_SOCKET" \
  --set images.web=localhost/teleward-web:local \
  --set images.api=localhost/teleward-api:local \
  --set images.mediaGateway=localhost/teleward-media-gateway:local \
  --set images.streamSim=localhost/teleward-stream-sim:local \
  --wait --wait-for-jobs --timeout 8m
for deployment in web api media-gateway stream-sim smoke-issuer; do
  kubectl -n teleward rollout status "deployment/${deployment}" --timeout=3m
done
```

The same commands work with Docker: drop `KIND_EXPERIMENTAL_PROVIDER` and the `docker` shim, use
`deploy/kind.yaml` directly (the host socket is `/var/run/docker.sock`), drop `local.floci.socketPath`
and the four `images.*` overrides, and replace `podman build` above with `docker build`. GitHub Actions
runs exactly that path in the `kubernetes-smoke` job.

floci is an emulator, not a dependency of the smoke checks: on rootless Podman the in-VM socket is
not reachable from the kind node, so it cannot run its Lambda containers. It is privileged in this
throwaway profile and has no Kubernetes probes for that reason; no application pod is privileged.
The smoke test uses its own JWKS issuer instead of Cognito, so it is deterministic on both engines.

kind 0.33.0's kindnet does enforce NetworkPolicy, so the chart's default-deny ingress and egress and its
explicit allows (the client/server matrix in [ADR 0012](../adr/0012-kubernetes-and-ecs-express.md)) are
exercised locally and in CI. Two paths only a policy-enforcing run finds are covered by the smoke:
web to api (`/en/directory`) and, in the local profile without the smoke issuer, media-gateway to floci.
On EKS the same policies are enforced only because `deploy/eks/cluster.yaml` sets
`enableNetworkPolicy: "true"` in the vpc-cni addon configuration.

## 5. Smoke checks through the Gateway

`scripts/k8s-smoke.ts` is the seam test CI runs: it signs one short-lived token with the key created by
`init`, then checks that the web page returns HTML, `/health` reports `database: up`, `/en/directory`
returns 200 (the web pod's server-side fetch of the api, which a missing NetworkPolicy allow turns into 503), an SSE stream
stays open and emits `: heartbeat`, and a WebSocket upgrade without a bearer subprotocol is refused
with 401 by media-gateway. `http://127.0.0.1:8080` is the Gateway, reached by port-forward:

```sh
service=$(kubectl get services -A \
  -l gateway.envoyproxy.io/owning-gateway-name=teleward \
  -o jsonpath='{.items[0].metadata.name}')
namespace=$(kubectl get services -A \
  -l gateway.envoyproxy.io/owning-gateway-name=teleward \
  -o jsonpath='{.items[0].metadata.namespace}')
kubectl -n "$namespace" port-forward "service/${service}" 8080:80 &
GATEWAY_URL=http://127.0.0.1:8080 HOST_HEADER=teleward.local node scripts/k8s-smoke.ts check
```

`GATEWAY_URL` must be a loopback URL (`http://127.0.0.1:8080` or `https://127.0.0.1:8443`) unless
`SMOKE_ALLOW_REMOTE_GATEWAY=1` is set deliberately, and a remote URL must be `https://`: every check sends a
bearer token, so the script refuses a cleartext `http://` hop to a non-loopback host even with the opt-in.
For `https://` it sets the TLS server name (SNI) to `HOST_HEADER`, so the Gateway picks the right listener and
the certificate is checked against the route hostname. To inspect by hand,
`curl -H 'Host: teleward.local' http://127.0.0.1:8080/health` through the same port-forward. The web
app's Cognito settings are compile-time `VITE_*` values: the local image
renders the page but a full sign-in needs a rebuild with the bootstrap values from
[identity.md](identity.md). The smoke test signs its own token for the SSE seam instead.

## 6. Cleanup

```sh
kubectl -n teleward delete pods --all
helm uninstall teleward --namespace teleward
helm uninstall eg --namespace envoy-gateway-system
kind delete cluster --name "$CLUSTER_NAME"
podman rm -f $(podman ps -aq --filter name=teleward) 2>/dev/null || true
rm -rf .smoke
```

The local profile's PostgreSQL StatefulSet, its PVC, the floci Deployment, their Services and the
three dev Secrets are `pre-install` hooks, so Helm does not delete them on `helm uninstall`. If you
keep the cluster instead of deleting it, remove the leftovers explicitly:

```sh
kubectl -n teleward delete statefulset postgres
kubectl -n teleward delete deployment floci
kubectl -n teleward delete service postgres floci --ignore-not-found
kubectl -n teleward delete secret teleward-database teleward-postgres teleward-media --ignore-not-found
kubectl -n teleward delete pvc data-postgres-0
```

The local dependencies are install-only hooks: `helm upgrade` leaves PostgreSQL and floci running
instead of recreating the database, but it also does not update changed `local.devSecrets` values or
apply template changes to PostgreSQL/floci. Reinstall the release to apply those changes. The same
hook ordering is required because the migration Job is a `pre-install` hook and Helm creates normal
resources only after all pre-install hooks finish.

CI deletes its cluster in an `always()` step, so a failing smoke check never leaves resources behind.

## 7. EKS runbook (documentation only — do not deploy)

The control plane costs **0.10 USD per hour** (about **72 USD per 720-hour month**) whether or not a
pod runs. That is the reason there is no automatic EKS job. Prices below are estimates as of
2026-12-02; confirm them with the AWS Pricing API or the console before any manual deploy.

1. Set a region lock and a session. Never create an IAM user; use `aws login` from the console session
   as in [production.md](production.md).

   ```sh
   export AWS_REGION=eu-north-1
   aws login
   aws sts get-caller-identity
   ```

2. Create the demo cluster from the pinned config. This command is **documentation only** and must be
   run deliberately by the owner; keep the TTL tag so a forgotten cluster is visibly expiring. The config
   turns on NetworkPolicy enforcement in the managed vpc-cni addon (`configurationValues`
   `{"enableNetworkPolicy":"true"}`); without it the chart's default-deny policies are accepted and not
   applied. `node scripts/k8s-eks-config.ts` checks that offline.

   ```sh
   eksctl create cluster -f deploy/eks/cluster.yaml
   ```

   Nodes: two `t3.small` on-demand instances are roughly 0.042 USD/h each, about 60 USD/month for a
   pair. They sit in public subnets with public IPs, which avoids a NAT gateway (about 0.045 USD/h
   plus per-GB charges) for a throwaway demo. Do not use that shape for patient data. A single NLB for
   the Gateway is roughly 0.023 USD/h plus capacity units; keep one Gateway and delete it on teardown.
   RDS for a real demo adds a `db.t4g.micro` (about 0.017 USD/h) — see [production.md](production.md)
   for the stop/start and snapshot steps.

3. Create the TLS Secret, then install Envoy Gateway and the chart with the EKS profile. The chart's
   `gateway.tls.secretName` is `teleward-tls`, and the Gateway fails to render if TLS is enabled
   without a Secret name. Replace the placeholder issuer, client id and image digests in
   `deploy/helm/teleward/values-eks.yaml` first (the AWS deploy (ADR 0016) fills the digests; the chart refuses to render while a `REPLACE` placeholder remains); the chart itself
   contains no credentials and creates no database.

   With cert-manager and a `letsencrypt-prod` ClusterIssuer already in the cluster:

   ```sh
   kubectl create namespace teleward --dry-run=client -o yaml | kubectl apply -f -
   cat <<'EOF' | kubectl apply -f -
   apiVersion: cert-manager.io/v1
   kind: Certificate
   metadata:
     name: teleward-tls
     namespace: teleward
   spec:
     secretName: teleward-tls
     dnsNames:
       - teleward.example.org
     issuerRef:
       name: letsencrypt-prod
       kind: ClusterIssuer
   EOF
   kubectl -n teleward wait --for=condition=Ready certificate/teleward-tls --timeout=10m
   ```

   Or import an ACM/Let's Encrypt certificate whose DNS name matches the Gateway hostname:

   ```sh
   kubectl -n teleward create secret tls teleward-tls \
     --cert=fullchain.pem --key=privkey.pem
   ```

   Then install. The HTTP listener only redirects to HTTPS; the application routes attach to the
   HTTPS listener and add HSTS.

   ```sh
   helm install eg oci://docker.io/envoyproxy/gateway-helm --version v1.10.0 \
     --namespace envoy-gateway-system --create-namespace --wait
   helm install teleward deploy/helm/teleward \
     --namespace teleward --create-namespace \
     --values deploy/helm/teleward/values-eks.yaml \
     --wait --wait-for-jobs --timeout 10m
   kubectl -n teleward get gateway teleward -o yaml
   curl -sSI http://teleward.example.org | grep -E '^(HTTP|location)'
   curl -sSI https://teleward.example.org | grep -i '^strict-transport-security'
   ```

4. Verify with the same public seams as kind. The EKS profile serves only HTTPS (the HTTP listener answers
   301), so port-forward the Envoy service's port 443 and keep the route hostname as the TLS server name:
   `HOST_HEADER` becomes the SNI and the name the certificate is checked against, so no `--resolve` is
   needed. The smoke issuer is not enabled in this profile, so pass a real Cognito access token in
   `SMOKE_BEARER_TOKEN`; the script validates that it is a compact JWS and never logs it. A certificate from
   a private CA needs `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. Pointing `GATEWAY_URL` at the public host needs
   `SMOKE_ALLOW_REMOTE_GATEWAY=1` and `https://`; plain `http://` is refused.

   ```sh
   service=$(kubectl get services -A \
     -l gateway.envoyproxy.io/owning-gateway-name=teleward \
     -o jsonpath='{.items[0].metadata.name}')
   namespace=$(kubectl get services -A \
     -l gateway.envoyproxy.io/owning-gateway-name=teleward \
     -o jsonpath='{.items[0].metadata.namespace}')
   kubectl -n "$namespace" port-forward "service/${service}" 8443:443 &
   # Paste the Cognito access token the web app receives after sign-in.
   read -r -s SMOKE_BEARER_TOKEN
   export SMOKE_BEARER_TOKEN
   GATEWAY_URL=https://127.0.0.1:8443 HOST_HEADER=teleward.example.org \
     node scripts/k8s-smoke.ts check
   ```

5. Teardown and cost check. `delete cluster` removes the control plane, nodegroups and the load
   balancers eksctl created; check that no EIP, NAT gateway or volume is left behind.

   ```sh
   helm uninstall teleward --namespace teleward
   helm uninstall eg --namespace envoy-gateway-system
   eksctl delete cluster -f deploy/eks/cluster.yaml --wait
   aws eks list-clusters --region eu-north-1
   aws ec2 describe-addresses --region eu-north-1 --query 'Addresses[].AllocationId'
   aws ec2 describe-nat-gateways --region eu-north-1 --query 'NatGateways[?State!=`deleted`].NatGatewayId'
   aws ce get-cost-and-usage \
     --time-period Start=$(date -u -v-1d +%F),End=$(date -u +%F) \
     --granularity DAILY --metrics UnblendedCost \
     --filter '{"Dimensions":{"Key":"REGION","Values":["eu-north-1"]}}'
   ```

   A zero-length cluster list, no addresses and no live NAT gateways mean the demo stopped billing.
   The cost query is the final check; allow up to 24 hours for the last charges to appear.

### AI triage assistant settings (documentation only)

The api turns the AI triage assistant on when `OPENROUTER_API_KEY` is set, and then also needs `TRIAGE_PROPOSAL_SECRET` (32 to 256 printable characters; the api refuses to start without it, [ADR 0014](../adr/0014-ai-triage-assistant.md)). Both come from a Secret, never from `values.yaml`, and the chart does not reference them yet: add `secretKeyRef` entries to the api container in the same way as `DATABASE_URL` (`teleward.databaseUrlEnv`) before turning the assistant on in a cluster. `TRIAGE_PER_MINUTE` is counted per api task, so with N replicas a login can send up to N times that a minute; the daily cap lives in PostgreSQL and is exact. Without the key the api answers 503 `off` and the page says the assistant is switched off.

## 8. Troubleshooting

- Podman socket mount refused: check `KIND_EXPERIMENTAL_PROVIDER=podman` and that the machine is
  running (`podman machine list`). On Docker, use `deploy/kind.yaml` unchanged.
- `floci` not ready: the node must mount the container engine socket at `/var/run/docker.sock`; floci
  needs it to start the pre-token Lambda.
- The images are not found in kind: rerun `kind load docker-image` for all four services after every
  rebuild; `imagePullPolicy: IfNotPresent` then uses the loaded copy.
- SSE returns 401: the smoke token is signed for the local issuer fixture. Rerun
  `node scripts/k8s-smoke.ts init` and reinstall the chart with the new JWKS if the key changed.
