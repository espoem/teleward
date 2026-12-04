# Production runbook: deploy to AWS and tear down

The decisions are in [ADR 0016](../adr/0016-aws-production-deploy.md). This runbook is the commands, in the order they are run, for the owner's account in `eu-north-1`. Every `aws` call names `--profile espoem --region eu-north-1` unless it says otherwise. Nothing here prints a secret.

Who runs what: steps 1 to 6 are done once by the owner (they create IAM, GitHub and SSM state). Steps 7 to 9 are a normal deployment. Step 10 is the safety net.

## Cost per hour

Prices are the public AWS price list for eu-north-1, downloaded on 2026-12-04 (list dates: EC2 2026-12-03, RDS 2026-12-02, ECS, ELB and VPC 2026-11-25). Re-check with the commands in the last section before relying on them.

| Resource                                                                                  | Unit price                           | Quantity                                   | USD per hour   |
| ----------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------ | -------------- |
| Fargate vCPU (x86_64)                                                                     | 0.0445 per vCPU-hour                 | 3 tasks x 0.25 vCPU                        | 0.0334         |
| Fargate memory                                                                            | 0.0049 per GB-hour                   | 3 tasks x 0.5 GB                           | 0.0074         |
| Fargate ephemeral storage                                                                 | free up to 20 GiB per task           | 3 x 20 GiB                                 | 0              |
| Application Load Balancer, shared                                                         | 0.02394 per hour                     | 1                                          | 0.0239         |
| ALB capacity units                                                                        | 0.0076 per LCU-hour                  | about 1 (a demo's traffic is far below it) | 0.0076         |
| Public IPv4 addresses                                                                     | 0.005 per address-hour               | 2 (ALB) + 3 (tasks) + 1 (RDS)              | 0.0300         |
| RDS PostgreSQL db.t4g.micro, single-AZ                                                    | 0.016 per hour                       | 1                                          | 0.0160         |
| RDS gp3 storage                                                                           | 0.12 per GB-month                    | 20 GB (per hour: 20 x 0.12 / 730)          | 0.0033         |
| Lambda, SQS, EventBridge, Cognito (Essentials, under 10,000 MAU), SSM standard parameters | free tier or below one cent per hour |                                            | about 0        |
| CloudWatch Logs                                                                           | 0.54 per GB ingested                 | one-day retention, a few MB                | about 0        |
| **Total**                                                                                 |                                      |                                            | **about 0.12** |

A deployment of 1 hour costs about 0.12 USD; the longest (4 hours) about 0.49 USD. A snapshot kept after teardown costs 0.09 USD per GB-month (a 20 GB database: up to 1.80 USD per month) until it is deleted. ECR storage is 0.10 USD per GB-month for the five images kept, and the registry stack deletes them at teardown. Not used, and why: a NAT gateway is 0.046 USD per hour plus 0.046 per GB, more than the three task addresses (0.015); interface endpoints cost more per hour than the addresses they would replace.

## 1. Log in and check the account

The account uses console sessions, so the CLI login opens the browser:

```sh
aws login --profile espoem
aws sts get-caller-identity --profile espoem --region eu-north-1
```

The second command prints the account id, the user and the ARN. If it says the session expired, run the first one again.

## 2. Check what the first deploy depends on (read-only)

Some facts could not be verified before this runbook was written. Each has a read-only check; run them before step 4 and fix the code if one fails.

```sh
aws rds describe-db-engine-versions --engine postgres --engine-version 18.7 --query 'DBEngineVersions[].EngineVersion' --profile espoem --region eu-north-1
aws lambda list-layer-versions --layer-name arn:aws:lambda:eu-north-1:615299751070:layer:AWSOpenTelemetryDistroJs --max-items 1 --query 'LayerVersions[0].LayerVersionArn' --profile espoem --region eu-north-1
aws ssm describe-parameters --parameter-filters 'Key=Name,Option=BeginsWith,Values=/teleward/' --query 'Parameters[].Name' --profile espoem --region eu-north-1
```

The first must print `18.7` (the owner saw it on 2026-11-28; if it prints nothing, change the version in `PostgresEngineVersion.of(...)` in `infra/cdk/lib/database.ts` to the newest 18.x it lists). The second must print a layer ARN; if it fails, find the layer's account for eu-north-1 and set the repository variable `ADOT_LAYER_ARN`. The third lists the secret parameters that step 5 creates.

A dry look at what a deployment would create, with no AWS call that changes anything (it needs step 3 done once, because the CDK reads its bootstrap stack):

```sh
pnpm -C infra/cdk exec cdk diff 'teleward-demo*' --profile espoem --region eu-north-1 \
  -c imageTag=0123456789abcdef0123456789abcdef01234567 -c ttlHours=1 \
  -c functionsDir=.build/functions -c preTokenDir=.build/pre-token
```

Build the Lambda directories first with `node scripts/aws-bundles.ts infra/cdk/.build`.

## 3. Bootstrap the CDK (once, owner)

The deploy workflow assumes the CDK's own roles, so the account must be bootstrapped in eu-north-1. The default CloudFormation execution role is AdministratorAccess; that is the CDK default and is accepted here (ADR 0016).

```sh
ACCOUNT="$(aws sts get-caller-identity --query Account --output text --profile espoem)"
pnpm -C infra/cdk exec cdk bootstrap "aws://${ACCOUNT}/eu-north-1" --profile espoem
```

## 4. Create the GitHub access (once, owner)

Print the plan first. It changes nothing and shows both trust policies and both permission policies:

```sh
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-bootstrap-oidc.ts --with-teardown-role
```

Read it. The deploy role trusts only `repo:espoem/teleward:environment:production`; the teardown role trusts only `repo:espoem/teleward:ref:refs/heads/main`. Leave out `--with-teardown-role` to create the deploy role alone (then the nightly teardown cannot run and expired stacks need a manual teardown). Then create them:

```sh
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-bootstrap-oidc.ts --with-teardown-role --apply
```

Set the repository variables from the ARNs it prints, and create the `production` environment with the owner as required reviewer:

```sh
gh variable set AWS_DEPLOY_ROLE_ARN --body "arn:aws:iam::${ACCOUNT}:role/teleward-github-deploy"
gh variable set AWS_TEARDOWN_ROLE_ARN --body "arn:aws:iam::${ACCOUNT}:role/teleward-github-teardown"
echo "{\"reviewers\":[{\"type\":\"User\",\"id\":$(gh api user --jq .id)}]}" | gh api -X PUT repos/espoem/teleward/environments/production --input -
```

## 5. Create the secrets (once, owner)

CloudFormation cannot create a SecureString, so the deploy only checks the names exist. These commands read the values from the keyboard or generate them; nothing is echoed and nothing goes into the shell history because `read -s` is used and the generated values are never printed.

```sh
put() { aws ssm put-parameter --name "/teleward/$1" --type SecureString --overwrite --value "$2" --profile espoem --region eu-north-1 >/dev/null; }
put database-password "$(openssl rand -hex 24)"
put triage-proposal-secret "$(openssl rand -hex 32)"
put media-ingest-token "$(openssl rand -hex 32)"
read -rs -p "OpenRouter API key: " KEY && echo && put openrouter-api-key "${KEY}"; unset KEY
```

`--overwrite` replaces a value, so rerunning `database-password` after a deploy would not match the running database: create it once. To rotate a value later, rotate it on the database too.

## 6. The budget (already there)

The account has the budget `monthly-5usd` (e-mail at 80 % actual and 100 % forecast, created 2026-11-28). Read its state before a deployment and after a teardown; stop deploying if it has fired:

```sh
aws budgets describe-budget --account-id "${ACCOUNT}" --budget-name monthly-5usd --profile espoem --region eu-north-1
```

Cost allocation tags are what let Cost Explorer split spend by `project`: activate the `project` tag once in the Billing console (Cost allocation tags); it takes a day to appear.

## 7. Deploy

From the branch or `main`, choose the lifetime (1 to 4 hours):

```sh
gh workflow run deploy.yml --ref main -f ttl_hours=1
gh run watch "$(gh run list --workflow deploy.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

GitHub lists a workflow for dispatch only once its file is on the default branch (`main`), so the first deployment of this workflow follows the merge of `mvp` into `main`; the nightly schedule also runs only from `main`, and is skipped until `AWS_TEARDOWN_ROLE_ARN` is set. The run waits for the owner's approval of the `production` environment. Then it validates `ttl_hours`, assumes the deploy role, checks the four SSM parameters exist, bundles the Lambda functions, resolves the ADOT layer, deploys `teleward-demo-registry`, builds and pushes the three images tagged with the commit, deploys `teleward-demo` (first pass), reads the web origin, deploys again with `-c webOrigin` (second pass), and runs the smoke steps:

- `checks`: `/health` of the api and the media gateway, `/` of the web app, and `POST /rum/v1/traces` with a wrong content type must be refused by the api (415 problem document), which proves `/rum` is routed to the api;
- gap G-18 item 3 and gap G-06: a snapshot of the user pool, the Cognito bootstrap against the real pool (it detaches the pre-token trigger with `UpdateUserPool`, seeds the doctor, nurse and patient with TOTP, and attaches it again), a comparison that no restated setting changed, then the Playwright subset `scopes`, `mfa` and `ws-idle` against the live hosted login (clinicians are asked for TOTP; the token scopes are the role's);
- the viewer WebSocket held 75 s with no media, past the 60 s ALB timeout;
- gap G-17: `monitoring.alert.raised` events put on the bus, one valid and one poison; the valid one must not reach the dead-letter queue and the poison one must (about ten minutes: three receives of 180 s).

The job summary lists the stack outputs (URLs, pool, queues). The stack expires after `ttl_hours` plus the time the deploy took (the tag is written by each `cdk deploy`).

## 8. Verify by hand

```sh
OUT() { aws cloudformation describe-stacks --stack-name teleward-demo --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text --profile espoem --region eu-north-1; }
curl -fsS "$(OUT ApiUrl)/health"
curl -fsS "$(OUT MediaGatewayUrl)/health"
curl -fsS -o /dev/null -w '%{http_code}\n' "$(OUT WebUrl)/"
aws cloudformation describe-stacks --stack-name teleward-demo --query 'Stacks[0].Tags' --profile espoem --region eu-north-1
```

The tags show `expires-at`. Sign in at the web URL with `doctor@teleward.local`; the password and TOTP secret are in the `.env.local` of the job only (they are never kept), so seed your own user with `scripts/cognito-bootstrap.ts` and `COGNITO_USER_POOL_ID`, `COGNITO_DOMAIN` and `ALLOW_REMOTE_COGNITO=1` set.

## 9. What it cost

Cost Explorer is a global API, so the account's region still applies to the call; a cost appears about a day after it is incurred:

```sh
aws ce get-cost-and-usage --time-period Start=2026-12-01,End=2026-12-08 --granularity DAILY --metrics UnblendedCost \
  --filter '{"Tags":{"Key":"project","Values":["teleward"]}}' --group-by Type=DIMENSION,Key=SERVICE \
  --profile espoem --region eu-north-1
```

Compare it with the table above; a service that costs more than expected is the first thing to look at. Verify the unit prices again from the public price list:

```sh
curl -sS https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRDS/current/eu-north-1/index.json | head -c 400
```

## 10. Tear down

The nightly workflow (`teardown.yml`, 02:17 UTC) removes every stack whose `expires-at` has passed. To remove one now, or to look first:

```sh
gh workflow run teardown.yml --ref main -f stack=teleward-demo -f dry_run=true
gh workflow run teardown.yml --ref main -f stack=teleward-demo
```

The same from a terminal with the owner's session (the script reads the stacks, snapshots, deletes and sweeps):

```sh
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-teardown.ts --stack teleward-demo --stack teleward-demo-registry --dry-run
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-teardown.ts --stack teleward-demo --stack teleward-demo-registry
```

It prints one line per step and a JSON report per stack: the snapshot id, whether the stack is gone, the leftovers it deleted, and any that remain. It exits 1 if anything remains or a step failed, and it is safe to run again.

### If the teardown fails

1. Read the last lines of the run. A message starting `Timed out waiting for` names the step; rerun the teardown, it resumes.
2. `DELETE_FAILED` on the stack: list why, fix it, rerun.

   ```sh
   aws cloudformation describe-stack-events --stack-name teleward-demo --query "StackEvents[?ResourceStatus=='DELETE_FAILED'].[LogicalResourceId,ResourceStatusReason]" --output text --profile espoem --region eu-north-1
   ```

   The usual cause is a resource Express still holds (a security group in use by the load balancer's network interfaces). Wait ten minutes and rerun; the teardown deletes the leftovers after the stack, and a leftover that blocks the stack goes first by hand: find it with the next command, delete it, rerun.

3. Leftovers remain after a successful stack delete (the report's `leftoversRemaining`): rerun. If they stay, list them by tag and delete them by hand (rules before target groups before the load balancer before security groups):

   ```sh
   aws elbv2 describe-load-balancers --query "LoadBalancers[?contains(LoadBalancerName, 'ecs-express')].[LoadBalancerArn,State.Code]" --output text --profile espoem --region eu-north-1
   aws ec2 describe-security-groups --filters Name=tag:project,Values=teleward --query 'SecurityGroups[].[GroupId,GroupName]' --output text --profile espoem --region eu-north-1
   ```

4. The snapshot step failed: the stack is kept on purpose (nothing is deleted without a snapshot). Check `aws rds describe-db-snapshots --db-snapshot-identifier <id>`; if the database is gone already there is nothing to save.
5. Last resort, to stop the bill: delete the stack in the console, then the load balancer and the RDS instance by hand, and check the cost report (step 9) the next day.

A kept snapshot is named `teleward-demo-<expiry>`. Delete it when it is no longer wanted:

```sh
aws rds describe-db-snapshots --snapshot-type manual --query 'DBSnapshots[?starts_with(DBSnapshotIdentifier, `teleward-`)].[DBSnapshotIdentifier,Status,AllocatedStorage]' --output text --profile espoem --region eu-north-1
aws rds delete-db-snapshot --db-snapshot-identifier <id> --profile espoem --region eu-north-1
```

## What was checked locally, and what only a deploy can check

Run from the repository root (CDK context is fake; nothing calls AWS):

```sh
node scripts/aws-bundles.ts infra/cdk/.build
pnpm -C infra/cdk exec cdk synth '*' --quiet --no-version-reporting --no-notices -c imageTag=0123456789abcdef0123456789abcdef01234567 -c ttlHours=1 -c functionsDir=.build/functions -c preTokenDir=.build/pre-token
FLOCI_ENDPOINT=http://localhost:4566 scripts/aws-teardown-floci.sh
docker build -f deploy/api.Dockerfile --secret id=npm_token,env=NODE_AUTH_TOKEN -t teleward-api:ci . && scripts/api-image-migrations.sh teleward-api:ci
AWS_ENDPOINT_URL=http://localhost:4566 AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test E2E_REMOTE=1 pnpm -C apps/web-e2e exec playwright test
```

(With Podman, set `CONTAINER_ENGINE=podman` for the image script and use `podman build`.) The last command runs the Cognito subset against floci in "remote" mode. Only a real deployment can show: the ADOT layer's availability, the Express endpoint and listener rule behaviour (the stack's host and priority assumptions), the shape of the `ECSManagedResourceArns` attributes the teardown reads, that the WebSocket survives the ALB, the real hosted login's TOTP prompt, and the EventBridge to SQS to Lambda pipeline. Each has a smoke step or a check above; none has run yet.
