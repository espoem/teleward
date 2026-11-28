# teleward

Tele-ICU monitoring and telemedicine consultation platform.

- Multi-camera bedside video grid with instant Focus switching, streamed as fragmented MP4 over WebSocket into Media Source Extensions.
- Live WaitingRoom and Alerts over Server-Sent Events.
- FHIR R4 API (Patient, Encounter, Appointment, Observation) with SMART on FHIR scopes, plus GraphQL for the dashboard, backed by PostgreSQL.
- Runs locally with mise, Podman, and floci; deploys to AWS (ECS Express Mode, Lambda, RDS, Cognito).

Status: under active development.

## Quick start

You need [mise](https://mise.jdx.dev), Podman (or Docker), and a GitHub account.

1. Create a classic personal access token with only the `read:packages` scope (GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)). GitHub Packages requires a token even for public packages, and teleward installs `@espoem/proxyloom-contracts` from there (the Directory consumer adds it). Store it in the macOS Keychain:

   ```sh
   security add-generic-password -a "$USER" -s github-packages-read -w
   ```

2. Copy the local environment file, which reads the token from the Keychain when mise loads it:

   ```sh
   cp mise.local.toml.example mise.local.toml
   mise trust
   ```

3. Install the toolchain and dependencies, then run every check:

   ```sh
   mise install
   pnpm install
   hk install --mise
   pnpm check            # Nx lint, typecheck, test, build
   hk check --all        # formatters and the other linters CI runs
   ```

The [local runbook](docs/runbooks/local.md) covers the details, including Linux and CI.

## Documentation

- [GLOSSARY.md](GLOSSARY.md): the domain language used in code, APIs, events, UI, and docs.
- [Architecture decision records](docs/adr/).
- [Local runbook](docs/runbooks/local.md).
- [PRODUCT.md](PRODUCT.md) and [DESIGN.md](DESIGN.md).
