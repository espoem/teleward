#!/usr/bin/env bash
# Exercises scripts/aws-teardown.ts against a local floci: dry run changes nothing, a real run deletes the expired
# stack, a second and a concurrent run are harmless, a remote endpoint is refused, an unexpired stack survives.
# Usage: FLOCI_ENDPOINT=http://localhost:4566 scripts/aws-teardown-floci.sh
set -euo pipefail

endpoint="${FLOCI_ENDPOINT:-http://localhost:4566}"
export AWS_ENDPOINT_URL="$endpoint" AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_REGION=eu-north-1 AWS_DEFAULT_REGION=eu-north-1
run() { node "$(dirname "$0")/aws-teardown.ts" "$@"; }
status() { aws cloudformation describe-stacks --stack-name "$1" --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo GONE; }

template="$(mktemp)"
trap 'rm -f "$template"' EXIT
cat >"$template" <<'JSON'
{"Resources":{"Queue":{"Type":"AWS::SQS::Queue"}},"Outputs":{"DatabaseInstanceIdentifier":{"Value":"teleward-expired-database"}}}
JSON

create() { # name expires-at
	aws cloudformation delete-stack --stack-name "$1" >/dev/null 2>&1 || true
	aws cloudformation create-stack --stack-name "$1" --template-body "file://$template" \
		--tags Key=project,Value=teleward "Key=expires-at,Value=$2" >/dev/null
}

create teleward-expired 2020-01-01T00:00:00Z
create teleward-fresh 2099-01-01T00:00:00Z

echo "== dry run changes nothing"
run --expired --dry-run
[[ "$(status teleward-expired)" != GONE ]] || {
	echo "dry run deleted the stack"
	exit 1
}

echo "== remote endpoint is refused"
if AWS_ENDPOINT_URL=https://cloudformation.eu-north-1.amazonaws.com run --expired --dry-run; then
	echo "a remote endpoint was accepted"
	exit 1
fi

echo "== two runs at once"
run --expired &
first=$!
run --expired &
second=$!
wait "$first"
wait "$second"
[[ "$(status teleward-expired)" == GONE || "$(status teleward-expired)" == DELETE_COMPLETE ]] || {
	echo "expired stack remains"
	exit 1
}

echo "== a later run is harmless"
run --expired
[[ "$(status teleward-fresh)" != GONE ]] || {
	echo "the unexpired stack was deleted"
	exit 1
}
aws cloudformation delete-stack --stack-name teleward-fresh
echo "teardown floci check passed"
