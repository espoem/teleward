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

# values-eks.yaml carries REPLACE placeholders that the chart refuses to render (templates/guards.yaml).
# Every EKS render here substitutes a syntactically valid digest and fake Cognito ids.
digest="sha256:$(printf '0%.0s' $(seq 1 64))"
eks_overrides=(
	--set "images.web=ghcr.io/espoem/teleward-web@${digest}"
	--set "images.api=ghcr.io/espoem/teleward-api@${digest}"
	--set "images.mediaGateway=ghcr.io/espoem/teleward-media-gateway@${digest}"
	--set "images.streamSim=ghcr.io/espoem/teleward-stream-sim@${digest}"
	--set config.cognitoIssuer=https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_example
	--set config.cognitoClientId=example
)

for values in values.yaml values-local.yaml values-eks.yaml; do
	echo "== ${values} =="
	extra=()
	if [ "$values" = values-eks.yaml ]; then extra=("${eks_overrides[@]}"); fi
	helm lint deploy/helm/teleward --values "deploy/helm/teleward/${values}" ${extra[@]+"${extra[@]}"}
	helm template teleward deploy/helm/teleward \
		--namespace teleward \
		--values "deploy/helm/teleward/${values}" ${extra[@]+"${extra[@]}"} >"${work}/${values}.yaml"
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

# The chart must refuse an EKS render that has TLS enabled but no Secret name. Each refusal is matched by
# its own message, so one failure cannot pass for another.
expect_refusal() {
	local message=$1
	shift
	if output=$(helm template teleward deploy/helm/teleward --namespace teleward "$@" 2>&1); then
		echo "FAIL: helm template succeeded where it must refuse: ${message}" >&2
		exit 1
	fi
	if ! grep -qF "$message" <<<"$output"; then
		echo "FAIL: helm template failed, but not with '${message}':" >&2
		echo "$output" >&2
		exit 1
	fi
}
expect_refusal 'gateway.tls.secretName is required' \
	--values deploy/helm/teleward/values-eks.yaml "${eks_overrides[@]}" --set gateway.tls.secretName=
# The EKS profile as committed still holds placeholder digests and must not render.
expect_refusal 'still holds the placeholder' --values deploy/helm/teleward/values-eks.yaml

# Policy structure, not names: selected pods, peers (namespace and pod selector in one peer) and ports must
# match the client/server matrix of ADR 0012, with nothing extra admitted. The smoke profile adds the
# local JWKS fixture, which the api and media-gateway fetch.
printf '{"keys":[]}\n' >"${work}/jwks.json"
helm template teleward deploy/helm/teleward \
	--namespace teleward \
	--values deploy/helm/teleward/values-local.yaml \
	--set smoke.enabled=true \
	--set-file smoke.jwks="${work}/jwks.json" >"${work}/values-smoke.yaml"
node scripts/k8s-policy-check.ts local "${work}/values-local.yaml.yaml"
node scripts/k8s-policy-check.ts smoke "${work}/values-smoke.yaml"
node scripts/k8s-policy-check.ts eks "${work}/values-eks.yaml.yaml"

# `eksctl create cluster --dry-run` needs AWS STS, so validate the parsed ClusterConfig directly: strict keys,
# string-map tags, node group size and the vpc-cni NetworkPolicy switch.
node scripts/k8s-eks-config.ts deploy/eks/cluster.yaml
