# Release runbook

## How a release happens

1. Merge a Conventional Commits pull request to `main`.
2. release-please opens (or updates) a release pull request with the new version and `CHANGELOG.md`.
3. Merging the release pull request creates the `v<version>` tag and GitHub Release.
4. `.github/workflows/release.yml` builds multi-arch images for every matrix entry, pushes them to `ghcr.io/espoem/teleward-<image>`, attests build provenance, generates a CycloneDX SBOM, and attaches it to the release.

## Rebuild an existing tag

Run the workflow manually:

```sh
gh workflow run release.yml -f tag=v1.2.3
```

or use the GitHub UI: Actions -> release -> Run workflow -> tag `v1.2.3`.

## Verify an attestation

```sh
gh attestation verify oci://ghcr.io/espoem/teleward-api:v1.2.3 \
  --owner espoem
```

## Local image build

```sh
podman build --platform linux/arm64 \
  -f deploy/api.Dockerfile \
  --secret id=npm_token,env=NODE_AUTH_TOKEN \
  -t teleward-api:local .
```
