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
# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() {
	rm -f "$template"
	aws rds delete-db-snapshot --db-snapshot-identifier teleward-expired-20200101T000000Z >/dev/null 2>&1 || true
	aws rds delete-db-instance --db-instance-identifier teleward-expired-database --skip-final-snapshot >/dev/null 2>&1 || true
}
trap cleanup EXIT
cat >"$template" <<'JSON'
{"Resources":{"Queue":{"Type":"AWS::SQS::Queue"}},"Outputs":{"DatabaseInstanceIdentifier":{"Value":"teleward-expired-database"}}}
JSON

create() { # name expires-at
	aws cloudformation delete-stack --stack-name "$1" >/dev/null 2>&1 || true
	aws cloudformation create-stack --stack-name "$1" --template-body "file://$template" \
		--tags Key=project,Value=teleward "Key=expires-at,Value=$2" >/dev/null
}

# A real database, so the snapshot path runs: the stack's output names it and the teardown must snapshot it first.
aws rds delete-db-instance --db-instance-identifier teleward-expired-database --skip-final-snapshot >/dev/null 2>&1 || true
aws rds delete-db-snapshot --db-snapshot-identifier teleward-expired-20200101T000000Z >/dev/null 2>&1 || true
aws rds create-db-instance --db-instance-identifier teleward-expired-database --engine postgres --engine-version 18.7 \
	--db-instance-class db.t4g.micro --master-username probe --master-user-password probe-password --allocated-storage 20 >/dev/null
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

snapshot_status="$(aws rds describe-db-snapshots --db-snapshot-identifier teleward-expired-20200101T000000Z --query 'DBSnapshots[0].Status' --output text)"
[[ "$snapshot_status" == available ]] || {
	echo "no snapshot was taken before the delete (status: $snapshot_status)"
	exit 1
}
[[ "$(aws rds describe-db-snapshots --db-instance-identifier teleward-expired-database --query 'length(DBSnapshots)' --output text)" == 1 ]] || {
	echo "two runs took more than one snapshot"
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
