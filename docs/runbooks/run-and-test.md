# Run and test: local and production, step by step

This page lists the steps in the order you run them. Each step links to the runbook section that has the details. Commands assume macOS with Podman; on Linux or Docker, read [local.md](local.md) first.

```mermaid
flowchart LR
    subgraph Local
        A[1. Toolchain and token] --> B[2. pnpm check]
        B --> C[3. Stack: Postgres, floci, Grafana]
        C --> D[4. Run api and web]
        C --> E[5. Integration and e2e tests]
        C --> F[6. Deploy seams on floci]
    end
    subgraph Production
        G[7. Before a deploy] --> H[8. Dry-run teardown]
        H --> I[9. Deploy and approve]
        I --> J[10. Test the live stack]
        J --> K[11. Teardown, check the account, cost]
    end
    F --> G
```

## Local

### 1. Toolchain and the package token, once

```sh
security add-generic-password -a "$USER" -s github-packages-read -w   # classic PAT, read:packages only
cp mise.local.toml.example mise.local.toml && mise trust
mise install
pnpm install
hk install --mise
```

Details: [local.md §1–2](local.md#1-toolchain).

### 2. Unit tests, types, lint, build

```sh
pnpm check            # nx run-many -t lint typecheck test build
hk check --all        # formatters and the linters CI runs
```

`pnpm check` also runs `cdk:test`, which synthesizes the stack without calling AWS. Among other things, it checks that the second deploy pass changes only the SPA app client, and that every `node scripts/*.ts` a workflow runs links under plain Node.

### 3. Start the local stack

```sh
podman machine start
podman compose up -d --wait        # POSTGRES_PORT=55432 … if 5432 is taken (local.md §4)
pnpm nx run api:migrate
pnpm identity:bootstrap            # Cognito pool on floci, seeded users, writes .env.local
```

Grafana: <http://localhost:3001> (admin / admin). Details: [local.md §4–5](local.md#4-local-stack), [identity.md](identity.md).

### 4. Run the api and the web app

```sh
pnpm nx run api:build
node --env-file=.env.local --import ./packages/runtime/dist/lifecycle.js --import ./apps/api/dist/telemetry.js apps/api/dist/main.js
pnpm --filter @teleward/web dev    # http://localhost:5173
```

Sign in as `doctor@teleward.local`, `nurse@teleward.local` or `patient@teleward.local` with `TelewardLocal1!`. floci's hosted login does not ask for the TOTP code. The web server forwards `/graphql`, `/stations`, `/appointments`, `/fhir` and `/rum` to the api, the same way it does on AWS. For traces in Grafana, add `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` to the api command ([local.md §4](local.md#run-the-api-with-traces)).

### 5. Integration and end-to-end tests

```sh
export DOCKER_HOST="unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}')"
export TESTCONTAINERS_RYUK_DISABLED=true
pnpm nx run api:integration                                # PostgreSQL 18.7 through Testcontainers
pnpm nx run functions:integration
pnpm -C apps/web-e2e exec playwright install chromium      # once
pnpm nx run web-e2e:e2e                                    # stack up and identity:bootstrap done
```

The webcam and media suites have their own targets, `web-e2e:e2e-webcam` and `web-e2e:e2e-media`, described in [local.md §10 and §23](local.md#10-media-path-one-live-bed-tile). For Lighthouse budgets, see [local.md §22](local.md#lighthouse-budgets).

### 6. Deploy seams on floci

CI runs these checks before anything reaches AWS.

```sh
node scripts/aws-bundles.ts infra/cdk/.build
(cd infra/cdk && pnpm exec cdk synth '*' --quiet --no-version-reporting --no-notices \
  -c imageTag=0123456789abcdef0123456789abcdef01234567 -c ttlHours=1 \
  -c functionsDir=.build/functions -c preTokenDir=.build/pre-token)
FLOCI_ENDPOINT=http://localhost:4566 scripts/aws-teardown-floci.sh
```

The synth runs cdk-nag. The floci script runs the teardown script for real: a dry run, a real run, a concurrent run, and a remote endpoint it must refuse.

## Production

The owner runs everything here. Every `aws` call uses `--profile espoem --region eu-north-1`. The one-time setup (IAM, CDK bootstrap, GitHub environments, SSM secrets, budget) is in [production.md §1–7](production.md#1-log-in-and-check-the-account).

### 7. Before a deploy

- `main` is green in CI, including the floci seams from step 6.
- The account holds nothing but the CDK toolkits:

  ```sh
  aws login --profile espoem
  aws cloudformation list-stacks --profile espoem --region eu-north-1 \
    --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE DELETE_FAILED UPDATE_ROLLBACK_COMPLETE ROLLBACK_COMPLETE \
    --query 'StackSummaries[].StackName' --output text      # expect: teleward-toolkit (and proxyloom-toolkit)
  aws rds describe-db-snapshots --snapshot-type manual --profile espoem --region eu-north-1 \
    --query 'DBSnapshots[].DBSnapshotIdentifier' --output text   # expect: nothing
  ```

### 8. Dry-run teardown

```sh
gh workflow run teardown.yml --ref main -f dry_run=true
gh run watch "$(gh run list --workflow teardown.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

Expect `teardown (dry run): nothing to do`. `deploy.yml` refuses to start without a successful teardown run in the last three hours.

### 9. Deploy and approve

```sh
gh workflow run deploy.yml --ref main -f ttl_hours=1
gh run watch "$(gh run list --workflow deploy.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

Approve the `production` environment in GitHub when the run waits for it. The run takes about 40 minutes and tests the live stack itself:

| Step              | What it proves                                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| First pass        | The stack creates: VPC, RDS, Cognito, three Express services, Lambdas, queues                                                                         |
| Second pass       | The Cognito callback gets the web origin. Only the SPA client changes, so no service deploys again ([ADR 0016](../adr/0016-aws-production-deploy.md)) |
| Health and `/rum` | `/health` of the api and the media gateway, `/` of the web, `/rum` through the web to the api                                                         |
| Cognito subset    | MFA `ON`; the hosted login asks for the TOTP code at `/mfa`; token scopes per role; the api accepts real tokens and refuses others                    |
| WebSocket idle    | A viewer socket survives the 60 s ALB idle timeout                                                                                                    |
| Pipeline          | EventBridge to SQS to the notifier Lambda; a poison event reaches the dead-letter queue                                                               |
| Last pass         | The expiry starts after the deploy has finished; no service changes                                                                                   |

### 10. Test the live stack by hand

The stack lives `ttl_hours` after the last pass. While it does:

```sh
OUT() { aws cloudformation describe-stacks --stack-name teleward-demo --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text --profile espoem --region eu-north-1; }
curl -fsS "$(OUT ApiUrl)/health"
curl -fsS "$(OUT MediaGatewayUrl)/health"
curl -fsS -o /dev/null -w '%{http_code}\n' "$(OUT WebUrl)/"
OUT ExpiresAt
```

To sign in, or to rerun the deploy's Playwright subset from your machine, seed users into the live pool with a password of your own. The bootstrap then writes their TOTP secrets into `.env.local`:

```sh
export AWS_PROFILE=espoem AWS_REGION=eu-north-1 ALLOW_REMOTE_COGNITO=1 E2E_REMOTE=1
export TELEWARD_LOCAL_PASSWORD="$(openssl rand -base64 24 | tr -d '/+=')Aa1!"
export COGNITO_USER_POOL_ID="$(OUT UserPoolId)" COGNITO_DOMAIN="$(OUT CognitoDomain)"
export E2E_API_URL="$(OUT ApiUrl)" E2E_MEDIA_GATEWAY_URL="$(OUT MediaGatewayUrl)" E2E_WEB_ORIGIN="$(OUT WebUrl)"
node scripts/cognito-bootstrap.ts
pnpm -C apps/web-e2e exec playwright test     # the cognito-remote project: scopes, mfa, ws-idle
```

In a browser, open the web URL and sign in. Real Cognito asks clinicians for the TOTP code on a second page. Add the secret from `.env.local` to an authenticator app. Each code works once ([identity.md](identity.md)).

### 11. Teardown, the account, the cost

Every finished deploy run starts `teardown.yml` on its own. It waits for `ExpiresAt`, or removes a failed deploy at once. Then:

```sh
gh run watch "$(gh run list --workflow teardown.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
# step 7's two checks again; the teardown keeps one final snapshot (0.09 USD per GB-month), delete it:
aws rds delete-db-snapshot --db-snapshot-identifier <id> --profile espoem --region eu-north-1
```

Cost appears about a day later ([production.md §10](production.md#10-what-it-cost)). If the teardown fails, see [production.md §11](production.md#if-the-teardown-fails).
