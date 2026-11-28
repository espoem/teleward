# 1. Workspace and toolchain

- Status: accepted
- Date: 2026-11-28

## Context

teleward has several deployables (web, api, media-gateway, stream-sim, Lambdas) and shared libraries (domain, contracts). Contributors and CI must run the same tool versions, and checks must stay fast as the code grows. The project follows the newest major versions of its tools, release candidates included, verified against the registries.

## Decision

- **Nx 24.1 monorepo on pnpm 12.** One project graph drives `lint`, `typecheck`, `test`, and `build`, and `nx affected` runs only what a change touches. Nx infers `typecheck` and `build` from each project's `tsconfig` (`@nx/js/typescript`) and `test` from its Vitest config (`@nx/vitest`). Nx Cloud is off (`neverConnectToCloud`, `NX_NO_CLOUD`). Turborepo was rejected: proxyloom also needs Python projects in the graph (`@nxlv/python`), and one graph-aware tool for both repositories keeps them consistent.
- **TypeScript 7 `tsc` with the TypeScript 6 API side by side.** TypeScript 7.0 is the native compiler and ships no compiler API, which Nx, Vite, and Vitest need. Following [nx.dev/docs/kb/typescript-7](https://nx.dev/docs/kb/typescript-7), `typescript` resolves to `@typescript/typescript6@6.0.2` (the API) and `@typescript/native` resolves to `typescript@7.0.2`, whose `tsc` binary is the one Nx runs. Revisit when Nx supports the TypeScript 7.1 API.
- **mise pins every tool** (`mise.toml`, with `mise.lock` holding checksums for macOS and Linux on arm64 and x64): Node 26, pnpm 12, Docker Compose 5.8.1, hk, and the linters. CI installs the same set with `jdx/mise-action`. Telemetry stays off (`DO_NOT_TRACK`, `DISABLE_TELEMETRY`).
- **pnpm 12 `allowBuilds`** lists only `nx`. No other dependency may run install scripts.
- **Lint and format:** oxlint and oxfmt for TypeScript, JavaScript, JSON, CSS, and Markdown; markdownlint-cli2; actionlint, shellcheck, shfmt, taplo, yamlfmt, and hadolint for the rest. Tabs wherever the format allows; YAML uses two spaces because the format forbids tabs. hk runs them on pre-commit and CI runs `hk check --all`, so local and CI results match. commitlint enforces Conventional Commits on the `commit-msg` hook and on every pull request.
- **GitHub Packages scope.** The committed `.npmrc` maps `@espoem` to `npm.pkg.github.com` and holds no credentials. pnpm 12 ignores credentials in a project `.npmrc` (a repository could otherwise send a contributor's token to a registry it controls, GHSA-3qhv-2rgh-x77r), so the token comes from the `pnpm_config__auth` environment variable (JSON keyed by registry and scope, with `${NODE_AUTH_TOKEN}` expanded by pnpm). `mise.local.toml` fills `NODE_AUTH_TOKEN` from the Keychain; CI sets both variables on the install step only, so no later step sees the token.
- **CI** runs on `ubuntu-latest` with Docker and pins every action by commit SHA. A floci probe job starts floci with the same flags as the local runbook and checks SQS and RDS PostgreSQL 18.7.

## Consequences

- Two TypeScript packages live side by side until Nx adopts the TypeScript 7 API. `tsc --version` reports 7.0.2; tools that import `typescript` get 6.0.2.
- Cloning teleward needs a classic PAT with `read:packages` before `pnpm install`, a cost the owner accepted for GitHub Packages (decision record in the proxyloom contracts ADR).
- Every new tool is added to `mise.toml`, not installed globally.
