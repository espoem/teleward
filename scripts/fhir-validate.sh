#!/usr/bin/env bash
set -euo pipefail

# Validate committed sample FHIR R4 resources with the pinned HL7 validator.
VERSION="7.0.8"
SHA256="c7c901a978bf9edc8511ffc957cdfa64bda72c500c6461cfe97a254d97759407"
URL="https://github.com/hapifhir/org.hl7.fhir.core/releases/download/${VERSION}/validator_cli.jar"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/teleward/fhir-validator"
JAR="${CACHE_DIR}/validator_cli-${VERSION}.jar"

mkdir -p "${CACHE_DIR}"
if [[ ! -f "${JAR}" ]]; then
	# A unique temp file per run, renamed into place only after the checksum passed: two cold-cache runs
	# (parallel CI jobs sharing a cache volume) never write or move the same file, and the rename is atomic.
	TMP="$(mktemp "${CACHE_DIR}/validator.XXXXXX")"
	trap 'rm -f "${TMP}"' EXIT
	curl -fsSL "${URL}" -o "${TMP}"
	echo "${SHA256}  ${TMP}" | sha256sum -c -
	mv "${TMP}" "${JAR}"
fi
echo "${SHA256}  ${JAR}" | sha256sum -c -

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SAMPLES="${ROOT_DIR}/apps/api/test/fixtures/fhir"

java -jar "${JAR}" \
	-version 4.0.1 \
	"${SAMPLES}"/*.json
