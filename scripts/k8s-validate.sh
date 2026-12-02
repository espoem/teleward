#!/usr/bin/env bash
# Lint and template every values file, then validate the rendered core resources against a pinned
# Kubernetes 1.37.0 JSON schema. CRDs are skipped here: Envoy Gateway installs and validates them
# server-side in the kind smoke job; kubeconform has no bundled schema for custom resources.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

# master commit of yannh/kubernetes-json-schema checked on 2026-12-02.
schema_commit=e62c03bd5a52fd34ff6ac28d083e2a300e0ae7c1
schema_location="https://raw.githubusercontent.com/yannh/kubernetes-json-schema/${schema_commit}/v1.37.0-standalone{{ .StrictSuffix }}/{{ .ResourceKind }}{{ .KindSuffix }}.json"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for values in values.yaml values-local.yaml values-eks.yaml; do
	echo "== ${values} =="
	helm lint deploy/helm/teleward --values "deploy/helm/teleward/${values}"
	helm template teleward deploy/helm/teleward \
		--namespace teleward \
		--values "deploy/helm/teleward/${values}" >"${work}/${values}.yaml"
	kubeconform \
		-strict \
		-summary \
		-kubernetes-version 1.37.0 \
		-schema-location "$schema_location" \
		-skip GatewayClass,Gateway,HTTPRoute,BackendTrafficPolicy \
		"${work}/${values}.yaml"
done

# The EKS profile consumes real media: it must not deploy the local stream-sim producer.
if grep -qE '^  name: stream-sim$' "${work}/values-eks.yaml.yaml"; then
	echo "FAIL: the EKS render contains a stream-sim Deployment" >&2
	exit 1
fi

# The EKS path serves only HTTPS, with an HTTP redirect and HSTS.
for needle in 'name: https' 'protocol: HTTPS' 'name: teleward-tls' 'Strict-Transport-Security' 'RequestRedirect'; do
	if ! grep -qF "$needle" "${work}/values-eks.yaml.yaml"; then
		echo "FAIL: the EKS render is missing '${needle}'" >&2
		exit 1
	fi
done

# The chart must refuse an EKS render that has TLS enabled but no Secret name.
if helm template teleward deploy/helm/teleward \
	--namespace teleward \
	--values deploy/helm/teleward/values-eks.yaml \
	--set gateway.tls.secretName= >"${work}/eks-without-tls.yaml" 2>&1; then
	echo "FAIL: helm template succeeded with gateway.tls.enabled and an empty secretName" >&2
	exit 1
fi

# Default-deny ingress plus the explicit allows, on the local profile where postgres and floci run.
for needle in \
	'name: default-deny-ingress' \
	'name: allow-gateway-web' \
	'name: allow-gateway-api' \
	'name: allow-stream-to-media-gateway' \
	'name: allow-postgres' \
	'name: allow-floci'; do
	if ! grep -qF "$needle" "${work}/values-local.yaml.yaml"; then
		echo "FAIL: the local render is missing NetworkPolicy '${needle}'" >&2
		exit 1
	fi
done

# The smoke profile adds the local JWKS fixture. The default-deny policy must still let the api and
# media-gateway fetch it, or the authenticated SSE check fails with 401.
printf '{"keys":[]}\n' >"${work}/jwks.json"
helm template teleward deploy/helm/teleward \
	--namespace teleward \
	--values deploy/helm/teleward/values-local.yaml \
	--set smoke.enabled=true \
	--set-file smoke.jwks="${work}/jwks.json" >"${work}/values-smoke.yaml"
if ! grep -qF 'name: allow-apps-to-smoke-issuer' "${work}/values-smoke.yaml"; then
	echo "FAIL: the smoke render is missing the api/media-gateway to issuer NetworkPolicy" >&2
	exit 1
fi

# eksctl's ClusterConfig declares tags as map[string]string; a YAML scalar parses but eksctl rejects
# it. `eksctl create cluster --dry-run` needs AWS STS, so validate the parsed types directly.
node scripts/k8s-eks-config.ts deploy/eks/cluster.yaml
