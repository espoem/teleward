# 4. Supply chain and release

- Status: accepted
- Date: 2026-11-29

## Context

Every merge to `main` must be releasable and traceable: versioned changelogs, automated upgrades, security scans on pull requests, and multi-arch release images with provenance and an SBOM. The setup spans release-please, self-hosted Renovate, CodeQL, dependency review, gitleaks, and Trivy.

## Decision

- **release-please in manifest mode** (`.release-please-manifest.json`, `release-please-config.json`) versions the workspace root as one product, producing `v<version>` tags and `CHANGELOG.md`. It runs on push to `main` via `.github/workflows/release.yml` with least-privilege permissions per job.
- **Release images** are built when release-please creates a release (or on `workflow_dispatch` for an existing tag). The job is a matrix (currently `api`; web and media-gateway are one entry each). Images are multi-arch (`linux/arm64`, `linux/amd64`), tagged with the release tag and `sha-<12-char commit>`, pushed to `ghcr.io/espoem/teleward-<image>` with `docker/build-push-action` (`provenance: mode=max`, `sbom: true`). A CycloneDX SBOM is generated with `anchore/sbom-action`, attested against the image digest with `actions/attest-sbom`, and attached to the release; build provenance is attested with `actions/attest-build-provenance`. `anchore/sbom-action` scans the runner platform (amd64) only; the per-platform SBOMs from `sbom: true` cover both architectures. A manual rebuild validates the tag (`v<semver>`), passes it through `env`, and runs only from the default branch.
- **BuildKit secrets**: the GitHub Packages token enters the image build only as `--secret id=npm_token`, mounted at build time and never as an `ARG` or `ENV` layer. `deploy/api.Dockerfile` reads it inside the `RUN` steps that fetch and install dependencies. CI falls back from `GH_PACKAGES_TOKEN` to `GITHUB_TOKEN`, as `ci.yml` does.
- **The api image** uses `node:26-slim` pinned by its multi-arch index digest (the tag stays so Renovate can update it), fetches dependencies from the lockfile first so that layer is cached, reads the pnpm version from `package.json` `packageManager`, builds with Nx on the build platform (no emulated Node), deploys with `pnpm deploy --prod`, ships only `node_modules`, `dist` and the migrations without npm, runs as the numeric non-root user 1001, and starts with `node --import ./dist/telemetry.js dist/main.js`. Migrations are copied next to `dist` so `getMigrationsFolder()` resolves.
- **Security workflow** (`.github/workflows/security.yml`) runs on pull requests and pushes to `main`/`mvp`: CodeQL (javascript-typescript and actions), dependency review (fail on high, deny the GPL-3.0 and AGPL-3.0 SPDX identifiers; it needs the repository's Dependency graph, and while that is off the job fails with HTTP 403 "Dependency review is not supported on this repository"), gitleaks via the mise-pinned CLI, Trivy filesystem scan (vuln + misconfig, HIGH/CRITICAL, fails the job, SARIF limited to those severities and uploaded to code scanning except on fork pull requests), and a Trivy scan of a locally built api image (HIGH/CRITICAL with a fix available, fails the job). Trivy runs at the version pinned in `mise.toml`. It is fork-safe: no secrets, and `security-events: write` only on SARIF-uploading jobs.
- **Self-hosted Renovate** (`.github/workflows/renovate.yml`) runs on a schedule and `workflow_dispatch`, using `renovatebot/github-action` pinned by SHA with `RENOVATE_TOKEN`. Global options (`repositories`, `onboarding`, `requireConfig`, `secrets`) are `RENOVATE_*` variables in the workflow; `renovate.json5` holds repository options only. It covers npm (pnpm), mise, github-actions (SHA-pinned via `helpers:pinGitHubActionDigests`), dockerfile and docker-compose (digests), groups minors and patches while keeping majors separate, and adds a `hostRules` entry for `npm.pkg.github.com` whose token comes from `RENOVATE_GITHUB_PACKAGES_TOKEN` (read:packages). The pnpm and Trivy pins that exist in two places are grouped into one pull request each. `@espoem/*` is scoped to that registry via the committed `.npmrc`.
- **Every third-party action** is pinned to a full commit SHA with a version comment.

## Consequences

- Cloning and installing still requires a classic PAT with `read:packages` (accepted in issue 26).
- The owner must create the `RENOVATE_GITHUB_PACKAGES_TOKEN` secret (classic PAT, `read:packages`) before Renovate can upgrade `@espoem/*`.
- Adding web or media-gateway images is a one-line matrix change plus a `deploy/<name>.Dockerfile`.
- Release pull requests created with the default `GITHUB_TOKEN` trigger no CI. Set the optional `RELEASE_PLEASE_TOKEN` secret (a PAT or app token) if the default branch requires checks on them.
- `deny-licenses` is deprecated upstream. It stays because an allow-list would have to name every acceptable licence; replace it when the action removes the option.
