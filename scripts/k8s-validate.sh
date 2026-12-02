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
