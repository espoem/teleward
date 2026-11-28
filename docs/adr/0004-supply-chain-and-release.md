# 4. Supply chain and release

- Status: accepted
- Date: 2026-11-29

## Context

Every merge to `main` must be releasable and traceable: versioned changelogs, automated upgrades, security scans on pull requests, and multi-arch release images with provenance and an SBOM. The setup spans release-please, self-hosted Renovate, CodeQL, dependency review, gitleaks, and Trivy.

## Decision

- **release-please in manifest mode** (`.release-please-manifest.json`, `release-please-config.json`) versions the workspace root as one product, producing `v<version>` tags and `CHANGELOG.md`. It runs on push to `main` via `.github/workflows/release.yml` with least-privilege permissions per job.
- **Release images** are built when release-please creates a release (or on `workflow_dispatch` for an existing tag). The job is a matrix (currently `api`; web and media-gateway are one entry each). Images are multi-arch (`linux/amd64`, `linux/arm64`), pushed to `ghcr.io/espoem/teleward-<image>` with `docker/build-push-action` (`provenance: mode=max`, `sbom: true`). A CycloneDX SBOM is generated with `anchore/sbom-action` and attached to the release; build provenance is attested with `actions/attest-build-provenance`.
- **BuildKit secrets**: the GitHub Packages token enters the image build only as `--secret id=npm_token`, mounted at build time and never as an `ARG` or `ENV` layer. `deploy/api.Dockerfile` reads it inside the `RUN` that installs dependencies.
- **The api image** uses a Node 26 slim base pinned by digest, installs with pnpm, builds with Nx, deploys with `pnpm deploy --prod`, runs as a non-root user, and starts with `node --import ./dist/telemetry.js dist/main.js`. Migrations are copied next to `dist` so `getMigrationsFolder()` resolves.
- **Security workflow** (`.github/workflows/security.yml`) runs on pull requests and pushes to `main`/`mvp`: CodeQL (javascript-typescript and actions), dependency review (fail on high, deny GPL-3.0/AGPL licences), gitleaks via the mise-pinned CLI, Trivy filesystem scan (vuln + misconfig, HIGH/CRITICAL, SARIF uploaded to code scanning), and a Trivy scan of a locally built api image. It is fork-safe: no secrets, and `security-events: write` only on SARIF-uploading jobs.
- **Self-hosted Renovate** (`.github/workflows/renovate.yml`) runs on a schedule and `workflow_dispatch`, using `renovatebot/github-action` pinned by SHA with `RENOVATE_TOKEN`. `renovate.json5` covers npm (pnpm), mise, github-actions (SHA-pinned via `helpers:pinGitHubActionDigests`), dockerfile and docker-compose (digests), groups minors and patches while keeping majors separate, and adds a `hostRules` entry for `npm.pkg.github.com` whose token comes from `RENOVATE_GITHUB_PACKAGES_TOKEN` (read:packages). `@espoem/*` is scoped to that registry via the committed `.npmrc`.
- **Every third-party action** is pinned to a full commit SHA with a version comment.

## Consequences

- Cloning and installing still requires a classic PAT with `read:packages` (accepted in issue 26).
- The owner must create the `RENOVATE_GITHUB_PACKAGES_TOKEN` secret (classic PAT, `read:packages`) before Renovate can upgrade `@espoem/*`.
- Adding web or media-gateway images is a one-line matrix change plus a `deploy/<name>.Dockerfile`.
