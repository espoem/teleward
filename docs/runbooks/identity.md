# Identity runbook

Local sign-in uses Cognito as emulated by floci. See [ADR 0003](../adr/0003-identity-and-token-handling.md) for the design and for what floci does and does not do.

## Bootstrap

Start the stack, then create the pool, groups, resource server, app client, scope Lambda and seeded users:

```sh
podman compose up -d --wait
pnpm identity:bootstrap
```

The script is idempotent. It reuses the pool `teleward-local` and rewrites the git-ignored `.env.local` at the repository root with the pool id, client id, endpoints and the seeded credentials. A rerun keeps the TOTP secrets already in `.env.local`. To start clean, run `podman compose down -v`, delete `.env.local`, and bootstrap again. `.env.local` and any `.cognito-*` file hold local-only credentials: never commit them, and never paste their contents into issues or logs.

The AWS endpoint comes from `AWS_ENDPOINT_URL` (default `http://localhost:4566`). The script refuses any endpoint that is not `http://localhost:<port>` or `http://127.0.0.1:<port>`; a deliberate deploy sets `ALLOW_REMOTE_COGNITO=1` and real AWS credentials. The api reads `COGNITO_ISSUER`, `COGNITO_CLIENT_ID`, optional `COGNITO_RESOURCE_SERVER` (default `teleward`) and optional `PORT` (1 to 65535). Set `TELEWARD_LOCAL_PASSWORD` in `mise.local.toml` (git-ignored) to change the seed password; the default is for local development only.

## Seeded users

| Role    | Email                    | MFA              | Scopes in the access token                                                 |
| ------- | ------------------------ | ---------------- | -------------------------------------------------------------------------- |
| doctor  | `doctor@teleward.local`  | TOTP (preferred) | `openid email user/*.read user/*.write user/Appointment.* launch fhirUser` |
| nurse   | `nurse@teleward.local`   | TOTP (preferred) | `openid email user/*.read user/*.write user/Appointment.* launch fhirUser` |
| patient | `patient@teleward.local` | none             | `openid email patient/*.read patient/Appointment.* launch fhirUser`        |

The password is `TelewardLocal1!` unless `TELEWARD_LOCAL_PASSWORD` is set. floci's hosted login does not prompt for the TOTP code; the e2e suite proves MFA on the Cognito API sign-in instead.

Real Cognito's classic hosted UI asks for the code on a second page. A probe against a throwaway pool on 2026-12-11 (Lite tier, MFA `ON`, one enrolled user) recorded the flow the e2e helper in `apps/web-e2e/support/hosted-login.ts` follows:

- `GET /login` serves the password form with a `_csrf` field and sets the `XSRF-TOKEN` cookie.
- A correct password answers `302` to `/mfa` with the same query and sets the `cognito` cookie. There is no code in the redirect.
- `GET /mfa`, with the cookies, serves the code form: `_csrf` and `authentication_code`, posted back to `/mfa`.
- A right code answers `302` to the callback with `code`. A wrong code answers `302` back to `/mfa`.
- Each code is accepted once. A second sign-in with the code of a window already spent goes back to `/mfa`, so the e2e helper `unusedTotpCode` never reuses a window and skips the current one the first time it sees a secret.

## Run the stack by hand

```sh
pnpm nx run api:build
node --env-file=.env.local --import ./packages/runtime/dist/lifecycle.js --import ./apps/api/dist/telemetry.js apps/api/dist/main.js
pnpm --filter @teleward/web dev
```

The web app listens on <http://localhost:5173>, which is the registered callback origin (`/auth/callback`). Vite reads the `VITE_COGNITO_*` values from `.env.local`; the api reads `COGNITO_ISSUER` and `COGNITO_CLIENT_ID`.

## Run the e2e suite on Podman

```sh
export MISE_EXEC_AUTO_INSTALL=0
podman compose up -d --wait        # POSTGRES_PORT=55432 podman compose up -d --wait if 5432 is taken
pnpm identity:bootstrap
pnpm -C apps/web-e2e exec playwright install chromium   # once
mise exec -- pnpm nx run web-e2e:e2e
podman compose down -v
```

If 5432 is taken, also set `DATABASE_URL` for port 55432 in `mise.local.toml` (see `docs/runbooks/local.md`). The target builds the api, and Playwright starts the api (port 3000) and the web dev server (port 5173) itself, or reuses servers already running there. It signs in as doctor, nurse and patient through the hosted login and asserts the role shown, empty `localStorage` and `sessionStorage`, sign-out, the api answers (200 with `user/*.read`, a Bundle of at most the linked Patient for the patient, 401 without a token, OperationOutcome under `/fhir`), that the Appointment scopes are granted per role, a booking with validation errors, a live WaitingRoom position and a clinician calling the next patient (`booking.spec.ts`; needs `DATABASE_URL`), that a Patient recorded through FHIR appears on the Patients page read over GraphQL, the TOTP challenge for clinicians, and that crafted authorize requests cannot widen the SMART scopes. Chromium only. Traces are off in CI because they would record tokens.

## CI

The `e2e` job in `.github/workflows/ci.yml` runs the same steps on Docker (`PODMAN_SOCKET_PATH=/var/run/docker.sock`) and uploads the Playwright report when it fails.

## Troubleshooting

- `Invalid input` from the api or the web at start-up: `.env.local` is missing or stale. Run `pnpm identity:bootstrap`.
- The sign-in button does nothing: the browser console shows the cause. A CORS error on the token endpoint means the web origin is not `http://localhost:5173`.
- A token is rejected with 401 after `podman compose down -v`: the pool has a new id. Bootstrap again and restart the api.

## One run at a time, and the detached trigger

`pnpm identity:bootstrap` takes the lock file `.env.local.lock` (a complete file with its pid, put in place atomically, so a second run never finds it empty). A second run while the first lives stops with "Another run is in progress". A lock whose process is gone, one older than 30 minutes (the pid may belong to another program by now), and one without a readable pid for more than 10 seconds are taken over. Delete the file by hand only if none of these applies and you are sure no run is going.

While the users are seeded the pre-token trigger is detached, because the trigger replaces the token scope and drops the `aws.cognito.signin.user.admin` scope that TOTP enrollment needs. It is attached again in a `finally` and on SIGINT and SIGTERM. Residual risk: a SIGKILL or a power loss inside that window (a few seconds) leaves the pool without the trigger, and the pool then issues the scopes an authorize request asks for. It cannot be caught, so the next run looks first: before it touches anything else it describes the pool, and when the trigger is missing it says so and attaches it. After a killed bootstrap, run it again before you sign in to anything.

## Patient link and Appointment scopes

The api decides which Patient a login acts as from its own table `identity_patient_links` (the token's `sub` to a Patient), never from a token claim or a Cognito user attribute: anything stored in the pool could be changed by the user, a `sub` cannot. The access token carries no Patient, and a `patient` claim in a token is ignored. The bootstrap writes the seeded patient's `sub` as `E2E_PATIENT_SUB` into `.env.local`, and `pnpm scheduling:seed` links it to the demo Patient in the database. A patient with no link can sign in and gets no Appointments (403). The scopes added are `patient/Appointment.*` and `user/Appointment.*`. Run `pnpm identity:bootstrap` again to update an existing pool; it is idempotent. Only one run may be active: a second one stops at once (lock file `.env.local.lock`). Ctrl-C and SIGTERM put the pre-token trigger back before the script exits; after a SIGKILL, run the bootstrap again to attach it.
