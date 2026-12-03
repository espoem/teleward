#!/usr/bin/env bash
# The stack Lighthouse CI measures: the production build of the web app, in front of the real api and the local
# PostgreSQL (compose.yaml) with one seeded Directory provider. Started and stopped by `lhci collect`.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${DATABASE_URL:?DATABASE_URL must point at the local PostgreSQL}"
api_port="${LIGHTHOUSE_API_PORT:-3100}"
web_port="${LIGHTHOUSE_WEB_PORT:-4173}"
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT

# The Directory is public, so the api needs no real identity provider; the verifier reads a JWKS only when a token arrives.
PORT="$api_port" COGNITO_ISSUER="http://127.0.0.1:9/lighthouse" COGNITO_CLIENT_ID="lighthouse" \
	node apps/api/dist/main.js &

NODE_ENV=production PORT="$web_port" PUBLIC_BASE_URL="http://localhost:${web_port}" \
	DIRECTORY_API_URL="http://127.0.0.1:${api_port}" \
	pnpm -C apps/web exec react-router-serve build/server/index.js &

for _ in $(seq 1 60); do
	if curl -fsS "http://127.0.0.1:${api_port}/health" >/dev/null && curl -fsS "http://localhost:${web_port}/en/directory" >/dev/null; then
		echo "lighthouse stack ready"
		wait
	fi
	sleep 1
done
echo "the lighthouse stack did not become ready" >&2
exit 1
