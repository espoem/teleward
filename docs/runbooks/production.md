# Production runbook: deploy to AWS and tear down

The decisions are in [ADR 0016](../adr/0016-aws-production-deploy.md). This runbook is the commands, in the order they are run, for the owner's account in `eu-north-1`. Every `aws` call names `--profile espoem --region eu-north-1` unless it says otherwise. Nothing here prints a secret.

Who runs what: steps 1 to 7 are done once by the owner (they create IAM, CDK, GitHub and SSM state). Steps 8 to 10 are a normal deployment. Step 11 is the safety net.

## Cost per hour

Prices are the public AWS price list for eu-north-1, downloaded on 2026-12-04 (list dates: EC2 2026-12-03, RDS 2026-12-02, ECS, ELB and VPC 2026-11-25). Re-check with the commands in the last section before relying on them.

| Resource                                                                                  | Unit price                           | Quantity                                   | USD per hour   |
| ----------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------ | -------------- |
| Fargate vCPU (x86_64)                                                                     | 0.0445 per vCPU-hour                 | 3 tasks x 0.25 vCPU                        | 0.0334         |
| Fargate memory                                                                            | 0.0049 per GB-hour                   | 3 tasks x 0.5 GB                           | 0.0074         |
| Fargate ephemeral storage                                                                 | free up to 20 GiB per task           | 3 x 20 GiB                                 | 0              |
| Application Load Balancer, shared                                                         | 0.02394 per hour                     | 1                                          | 0.0239         |
| ALB capacity units                                                                        | 0.0076 per LCU-hour                  | about 1 (a demo's traffic is far below it) | 0.0076         |
| Public IPv4 addresses                                                                     | 0.005 per address-hour               | 2 (ALB) + 3 (tasks); the database has none | 0.0250         |
| Interface endpoints (SSM and X-Ray, one zone each)                                        | 0.0105 per endpoint-hour             | 2                                          | 0.0210         |
| RDS PostgreSQL db.t4g.micro, single-AZ                                                    | 0.016 per hour                       | 1                                          | 0.0160         |
| RDS gp3 storage                                                                           | 0.12 per GB-month                    | 20 GB (per hour: 20 x 0.12 / 730)          | 0.0033         |
| Lambda, SQS, EventBridge, Cognito (Essentials, under 10,000 MAU), SSM standard parameters | free tier or below one cent per hour |                                            | about 0        |
| CloudWatch Logs                                                                           | 0.54 per GB ingested                 | one-day retention, a few MB                | about 0        |
| **Total**                                                                                 |                                      |                                            | **about 0.14** |

The stack costs about 0.14 USD per hour while it exists, and it exists from the first pass of the deploy, not from the end. How long is not `ttl_hours` alone. The clock starts when the deployment is complete (the last pass of the deploy writes `expires-at`; until then the passes write a grace of two hours so the teardown cannot expire a stack under the deploy, and the teardown skips a stack a deploy is still building and any moment a run of `deploy.yml` is in progress). After that the hourly teardown (`17 * * * *`) removes the stack at its next run (under an hour), the teardown takes about 15 minutes, and GitHub may delay a scheduled run (it can be an hour or more under load, and it pauses schedules of a repository with no activity for 60 days; `deploy.yml` refuses to start without a successful teardown run in the last three hours). A hard backstop removes any stack older than 8 hours whatever its tag says. With a deploy of 1.5 hours (images, RDS, three Express services, the smoke steps; the job limit is 2 hours) and a two-hour delay as the worst case:

| `ttl_hours` | Typical lifetime (deploy 1.5 h + ttl + up to 1 h + 15 min) | Cost, typical | Worst case (typical + 2 h delay) | Cost, worst |
| ----------- | ---------------------------------------------------------- | ------------- | -------------------------------- | ----------- |
| 1           | up to 3 h 45 min                                           | up to 0.53    | 5 h 45 min                       | 0.81        |
| 4           | up to 6 h 45 min                                           | up to 0.95    | 8 h 45 min                       | 1.23        |

A deploy that fails midway keeps the longer expiry of its last pass (ttl plus the 2 h grace); tear it down at once with `gh workflow run teardown.yml --ref main -f stack=teleward-demo`. The monthly budget is 5 USD with alerts at 80 % (4 USD), so two deployments at the worst case of four hours (about 2.5 USD) leave room. Look at the budget (step 7) after each deployment. A snapshot kept after teardown costs 0.09 USD per GB-month (a 20 GB database: up to 1.80 USD per month) until it is deleted; every teardown keeps one, so count them (`aws rds describe-db-snapshots --snapshot-type manual`, step 11). ECR storage is 0.10 USD per GB-month for the five images kept, and the registry stack deletes them at teardown. Not used, and why: a NAT gateway is 0.046 USD per hour plus 0.046 per GB (EC2 price list, 2026-12-03), about twice the two interface endpoints that give the database Lambda functions the two AWS APIs they need; a public database would save the endpoints and was refused (ADR 0016).

## 1. Log in and check the account

The account uses console sessions, so the CLI login opens the browser:

```sh
aws login --profile espoem
aws sts get-caller-identity --profile espoem --region eu-north-1
```

The second command prints the account id, the user and the ARN. If it says the session expired, run the first one again.

## 2. Check what the first deploy depends on (read-only)

Each check is a describe, list or get call. Run them before step 3.

```sh
aws rds describe-db-engine-versions --engine postgres --engine-version 18.7 --query 'DBEngineVersions[].EngineVersion' --profile espoem --region eu-north-1
aws lambda get-layer-version-by-arn --arn arn:aws:lambda:eu-north-1:615299751070:layer:AWSOpenTelemetryDistroJs:18 --query '[Version,CompatibleRuntimes]' --profile espoem --region eu-north-1
aws ssm get-parameter --name /cdk-bootstrap/tlward/version --query Parameter.Value --profile espoem --region eu-north-1
aws ssm describe-parameters --parameter-filters 'Key=Name,Option=BeginsWith,Values=/teleward/' --query 'Parameters[].Name' --profile espoem --region eu-north-1
```

The first must print `18.7` (if it prints nothing, change the version in `PostgresEngineVersion.of(...)` in `infra/cdk/lib/database.ts` to the newest 18.x it lists). The second must list `nodejs24.x`: the stack pins version 18 of the ADOT layer in `infra/cdk/lib/teleward-app.ts` (AWS publishes the layer and refuses `list-layer-versions` on it, so nothing looks the version up; a newer version is a deliberate edit of that line). The third prints the CDK bootstrap version, or `ParameterNotFound` before step 4. The fourth lists the secret parameters that step 6 creates.

Check every IAM document the bootstrap creates with IAM Access Analyzer (read-only; the call validates, it creates nothing). Expect no `ERROR` and no `SECURITY_WARNING`; the two trust documents show a `WARNING` that the subject names an environment and not a branch, which is the design (the environment is limited to `main`, step 5):

```sh
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-bootstrap-oidc.ts --write-documents ./iam-documents > /dev/null
for file in iam-documents/identity-*.json; do
  echo "== ${file}"
  aws accessanalyzer validate-policy --policy-type IDENTITY_POLICY --policy-document "file://${file}" --query 'findings[].[findingType,issueCode]' --output text --profile espoem --region eu-north-1
done
for file in iam-documents/trust-*.json; do
  echo "== ${file}"
  aws accessanalyzer validate-policy --policy-type RESOURCE_POLICY --validate-policy-resource-type AWS::IAM::AssumeRolePolicyDocument --policy-document "file://${file}" --query 'findings[].[findingType,issueCode]' --output text --profile espoem --region eu-north-1
done
```

`iam-documents/` is git-ignored output; delete it afterwards. Then prove what the documents allow and refuse with `aws iam simulate-custom-policy` (read-only; it evaluates the documents and creates nothing). The script runs 47 cases, among them: a role is created only with the boundary, never over `teleward-github-*`, and the boundary cannot be removed or changed; a stack role cannot create roles or assume the bootstrap roles; the deploy role cannot assume the lookup, cfn-exec or default-qualifier roles; the teardown role deletes only tagged resources. It exits 1 on the first surprise:

```sh
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-simulate-policies.ts
```

The four identity documents report nothing (run on 2026-12-04). Each trust document reports a `SUGGESTION` (confirm the audience claim) and a `WARNING` that asks for a repository and branch in the subject; the subject names the repository and one environment, and the environment is limited to `main` in step 5. IAM does not evaluate `aws:ResourceTag` for Cognito user pool actions (an earlier version of the deploy policy tried and Access Analyzer said so), so the pool actions are limited by the `userpool/*` ARN of this account and region and by nothing else.

A dry look at what a deployment would create needs step 4 done once, because the CDK reads its bootstrap stack:

```sh
pnpm -C infra/cdk exec cdk diff 'teleward-demo*' --profile espoem --region eu-north-1 \
  -c imageTag=0123456789abcdef0123456789abcdef01234567 -c ttlHours=1 \
  -c functionsDir=.build/functions -c preTokenDir=.build/pre-token
```

Build the Lambda directories first with `node scripts/aws-bundles.ts infra/cdk/.build`.

## 3. Create the IAM state (once, owner)

This creates the GitHub OIDC provider, the permissions boundary `teleward-boundary`, the two customer managed policies that step 4 gives the CDK as its CloudFormation execution policy (instead of `AdministratorAccess`), the deploy role and the teardown role. Print the plan first; it changes nothing and shows every trust policy and permission document:

```sh
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-bootstrap-oidc.ts
```

Read it. Each role trusts one environment of this repository, one workflow file and the `main` ref: the deploy role `environment:production` and `deploy.yml@refs/heads/main`, the teardown role `environment:production-teardown` and `teardown.yml@refs/heads/main` (`sub`, `ref` and `job_workflow_ref`; AWS checks them itself, so a branch that declares the environment, or another workflow on `main`, cannot assume either role whatever GitHub's settings say). The deploy role may assume only the three CDK bootstrap roles of the project qualifier (`deploy`, `file-publishing`, `image-publishing`), never the CloudFormation execution role and never the lookup role (the app does no lookups). The teardown role may delete only resources tagged `project=teleward` or named `teleward-*`. The execution policies hold the actions the two stacks need, in this region: a role is created, and its policies and trust written, only while it carries `teleward-boundary`; the boundary cannot be removed or swapped; the two `teleward-github-*` roles, the project's CDK roles and every managed policy cannot be written by a stack; and the boundary itself allows no IAM write, so no stack role can create a role, a user or a policy. The VPC deletes need the tag `project=teleward`; EC2 tags are written while a resource is created or on a `project=teleward` resource, and `project` itself never changes. The `sub` condition uses GitHub's immutable subject format (`repo:espoem@<owner id>/teleward@<repository id>:…`, `SUBJECT_PREFIX` in `scripts/aws-oidc-policy.ts`), because the repository has `use_immutable_subject` on; a role with the name-only `repo:espoem/teleward:…` subject is refused with `Not authorized to perform sts:AssumeRoleWithWebIdentity`. Then create them:

```sh
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-bootstrap-oidc.ts --apply
```

`--deploy-role-only` leaves out the teardown role. Do not use it: the deploy workflow refuses to start without the teardown armed (step 5).

## 4. Bootstrap the CDK (once, owner)

The deploy workflow assumes the CDK's own roles, so the account must be bootstrapped in eu-north-1 with this project's qualifier (`tlward`) and toolkit stack (`teleward-toolkit`), so that it shares no role or bucket with another CDK project in the account (the default qualifier's `deploy` role can update any stack), and with the execution policies of step 3 and not `AdministratorAccess`. Run it after step 3 (the policies must exist). The qualifier cannot be changed cheaply afterwards:

```sh
ACCOUNT="$(aws sts get-caller-identity --query Account --output text --profile espoem)"
pnpm -C infra/cdk exec cdk bootstrap "aws://${ACCOUNT}/eu-north-1" --profile espoem \
  --qualifier tlward --toolkit-stack-name teleward-toolkit \
  --cloudformation-execution-policies "arn:aws:iam::${ACCOUNT}:policy/teleward-cdk-execution-infrastructure,arn:aws:iam::${ACCOUNT}:policy/teleward-cdk-execution-services"
```

If a deploy later fails with `AccessDenied` in CloudFormation, the execution policy lacks an action the stack needs: add it to `executionPolicies()` in `scripts/aws-oidc-policy.ts` (and the type to the table in `infra/cdk/test/execution-policy.spec.ts`, which fails for a resource type it does not know), rerun step 3 `--apply` (it adds a policy version), and redeploy. The scoped policy is the point; do not widen it to `*`. A role the stack creates is refused when it has no permissions boundary; the app puts the boundary on every role, and a test checks it.

## 5. Connect GitHub (once, owner)

Do this before the first deploy. The deploy workflow's first job (`armed`) refuses to start anything unless all of it holds: the variable `AWS_TEARDOWN_ROLE_ARN` is set, `teardown.yml` is active on `main`, and a run of it succeeded in the last three hours. Then nothing is created that no hourly run will take down.

```sh
gh variable set AWS_DEPLOY_ROLE_ARN --body "arn:aws:iam::${ACCOUNT}:role/teleward-github-deploy"
gh variable set AWS_TEARDOWN_ROLE_ARN --body "arn:aws:iam::${ACCOUNT}:role/teleward-github-teardown"
# production: the owner approves; main only
echo "{\"reviewers\":[{\"type\":\"User\",\"id\":$(gh api user --jq .id)}],\"deployment_branch_policy\":{\"protected_branches\":false,\"custom_branch_policies\":true}}" | gh api -X PUT repos/espoem/teleward/environments/production --input -
# production-teardown: no reviewer (a schedule cannot wait for one); main only. Create it now: GitHub otherwise creates it
# on first use, without any branch policy.
echo '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' | gh api -X PUT repos/espoem/teleward/environments/production-teardown --input -
for environment in production production-teardown; do
  gh api -X POST "repos/espoem/teleward/environments/${environment}/deployment-branch-policies" -f name=main -f type=branch
done
for environment in production production-teardown; do
  gh api "repos/espoem/teleward/environments/${environment}/deployment-branch-policies" --jq '.branch_policies[].name'
done
```

The last loop must print `main` twice. These settings are the owner's, and the roles do not depend on them (the trust documents name the workflow file and `main`), but the owner's approval and the environments' policies are the second lock.

Protect `main` and tighten the repository defaults (a push to `main` or a new workflow without a `permissions:` key must not be able to widen anything). Adjust the check names to the repository's:

```sh
gh api -X PUT repos/espoem/teleward/branches/main/protection --input - <<'JSON'
{"required_status_checks":{"strict":true,"contexts":[]},"enforce_admins":false,"required_pull_request_reviews":{"required_approving_review_count":1},"restrictions":null,"allow_force_pushes":false,"allow_deletions":false}
JSON
gh api -X PUT repos/espoem/teleward/actions/permissions/workflow --field default_workflow_permissions=read --field can_approve_pull_request_reviews=false
```

Then run the teardown once, so the heartbeat the deploy checks exists (a dry run counts; its `teardown` job must succeed, which proves the environment, the role and its trust conditions). If that first run cannot assume the role, suspect the `sub`, `ref` and `job_workflow_ref` conditions of the trust document; nothing has been created yet, so the failure is safe, and enable the schedule's workflow if GitHub lists it as disabled:

```sh
gh workflow run teardown.yml --ref main -f dry_run=true
gh workflow list --all | grep teardown
```

## 6. Create the secrets (once, owner)

CloudFormation cannot create a SecureString, so the deploy only checks the names exist. These commands read the values from the keyboard or generate them; nothing is echoed and nothing goes into the shell history because `read -s` is used and the generated values are never printed.

```sh
put() { aws ssm put-parameter --name "/teleward/$1" --type SecureString --overwrite --value "$2" --profile espoem --region eu-north-1 >/dev/null; }
put database-password "$(openssl rand -hex 24)"
put triage-proposal-secret "$(openssl rand -hex 32)"
put media-ingest-token "$(openssl rand -hex 32)"
read -rs -p "OpenRouter API key: " KEY && echo && put openrouter-api-key "${KEY}"; unset KEY
```

`--overwrite` replaces a value, so rerunning `database-password` after a deploy would not match the running database: create it once. To rotate a value later, rotate it on the database too.

## 7. The budget (already there)

The account has the budget `monthly-5usd` (e-mail at 80 % actual and 100 % forecast, created 2026-11-28). Read its state before a deployment and after a teardown; stop deploying if it has fired:

```sh
aws budgets describe-budget --account-id "${ACCOUNT}" --budget-name monthly-5usd --profile espoem --region eu-north-1
```

Cost allocation tags are what let Cost Explorer split spend by `project`: activate the `project` tag once in the Billing console (Cost allocation tags); it takes a day to appear.

## 8. Deploy

From `main` only (the workflow and the `production` environment refuse any other ref), choose the lifetime (1 to 4 hours, default 1):

```sh
gh workflow run deploy.yml --ref main -f ttl_hours=1
gh run watch "$(gh run list --workflow deploy.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

GitHub lists a workflow for dispatch only once its file is on the default branch (`main`), so the first deployment of this workflow follows the merge of `mvp` into `main`; the hourly teardown schedule also runs only from `main`. The first job, `armed`, fails at once (before the approval and before anything is created) unless the teardown variable, the workflow and a successful run of it in the last three hours are in place (step 5). The second job waits for the owner's approval of the `production` environment. Then it validates `ttl_hours`, assumes the deploy role and checks that the teardown role exists, checks the four SSM parameters exist, bundles the Lambda functions, deploys `teleward-demo-registry`, builds and pushes the three images tagged with the commit, renews the AWS session before every long phase (it lasts an hour), deploys `teleward-demo` (first pass), reads the web origin, deploys again with `-c webOrigin` (second pass), and runs the smoke steps:

- `checks`: `/health` of the api and the media gateway, `/` of the web app, and `POST /rum/v1/traces` with a wrong content type must be refused by the api (415 problem document), which proves `/rum` is routed to the api;
- the Cognito pool and its MFA: a snapshot of the user pool (settings plus its MFA configuration), the Cognito bootstrap against the real pool (it detaches the pre-token trigger with `UpdateUserPool`, seeds the doctor, nurse and patient, each with a TOTP device added through the `MFA_SETUP` challenge, and attaches the trigger again), a comparison that no restated setting changed and that MFA is still `ON` with TOTP enabled, then the Playwright subset `scopes`, `mfa` and `ws-idle` against the live hosted login: a correct password alone must not return an authorization code, the hosted login must ask for the TOTP code, the token scopes are the role's, and the deployed api answers a doctor token with 200 and a patient token with 403 on `/fhir/Patient`, and a missing or foreign token with 401;
- the viewer WebSocket held 75 s with no media, past the 60 s ALB timeout;
- the alert pipeline: `monitoring.alert.raised` events put on the bus, one valid and one poison; the notifier's own log line (`/teleward/teleward-demo/alert-notifier`) must show the valid event applied with outcome `sent`, and the poison event must reach the dead-letter queue while the valid one does not (about ten minutes: three receives of 180 s).

The job summary lists the stack outputs (URLs, pool, queues; the database has no address to print, it is reachable only from inside the VPC). The last step, `Start the clock`, deploys both stacks once more with no grace, so the stack expires `ttl_hours` after the deployment is complete; the passes before it carry a two-hour grace. The hourly teardown then removes it (the cost section has the lifetime). A failed deploy keeps the expiry of its last pass: tear it down by hand if you do not want to wait.

## 9. Verify by hand

```sh
OUT() { aws cloudformation describe-stacks --stack-name teleward-demo --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text --profile espoem --region eu-north-1; }
curl -fsS "$(OUT ApiUrl)/health"
curl -fsS "$(OUT MediaGatewayUrl)/health"
curl -fsS -o /dev/null -w '%{http_code}\n' "$(OUT WebUrl)/"
aws cloudformation describe-stacks --stack-name teleward-demo --query 'Stacks[0].Tags' --profile espoem --region eu-north-1
```

The tags show `expires-at`. Sign in at the web URL with `doctor@teleward.local`; the password and TOTP secret are in the `.env.local` of the job only (they are never kept), so seed your own user with `scripts/cognito-bootstrap.ts` and `COGNITO_USER_POOL_ID`, `COGNITO_DOMAIN` and `ALLOW_REMOTE_COGNITO=1` set.

## 10. What it cost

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

## 11. Tear down

Every finished run of `deploy.yml` starts `teardown.yml` (`workflow_run`). It waits until the stack's `expires-at` has passed, or removes the stack at once when the deploy failed, so a deployment does not depend on the schedule. GitHub runs the schedule hours late in this account ([ADR](../adr/0016-aws-production-deploy.md), amendment of 2026-12-10).

The hourly workflow (`teardown.yml`, at minute 17 of every hour, UTC) removes every stack whose `expires-at` has passed, or that is older than 8 hours, and retries every stack stuck in `DELETE_FAILED`. It skips a stack a deploy is still creating or updating, and does nothing while a run of `deploy.yml` is in progress or queued. It runs in the `production-teardown` environment, which has no reviewer and is limited to `main`.

The order inside a run: snapshot the database; delete the stack; if the delete ends in `DELETE_FAILED` (Express leaves its load balancer in the stack's subnets, which blocks the VPC), sweep the Express leftovers and delete the stack again, up to three times; sweep once more. The leftovers are found by tag (`project=teleward` and `stage=<stage>`, through the Resource Groups Tagging API) as well as in the stack outputs, so they are found when the stack is already gone, when a deploy failed before it wrote its outputs, and after an interrupted run. A run with `--expired` also sweeps every stage that has tagged resources and no stack. A refused delete (an untagged resource the role may not touch) is reported and the others still go. To remove one now, or to look first:

```sh
gh workflow run teardown.yml --ref main -f stack=teleward-demo -f dry_run=true
gh workflow run teardown.yml --ref main -f stack=teleward-demo
```

The same from a terminal with the owner's session (the script reads the stacks, snapshots, deletes and sweeps):

```sh
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-teardown.ts --stack teleward-demo --stack teleward-demo-registry --dry-run
AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-teardown.ts --stack teleward-demo --stack teleward-demo-registry
```

It prints one line per step and a JSON report per stack: the snapshot id, whether the stack is gone, the leftovers it deleted (or would delete, in a dry run: `leftoversPlanned`), and any that remain. A dry run exits 0. A real run exits 1 if anything remains, a resource was left on purpose or a step failed, and it is safe to run again.

### If the teardown fails

0. A warning `left in place` for the load balancer means another Express service in the VPC still uses it; it goes when that service does (its own teardown). The exit code is 1 on purpose, so the next hourly run looks again.
1. Read the last lines of the run. A message starting `Timed out waiting for` names the step; rerun the teardown, it resumes.
2. `DELETE_FAILED` on the stack: list why, fix it, rerun.

   ```sh
   aws cloudformation describe-stack-events --stack-name teleward-demo --query "StackEvents[?ResourceStatus=='DELETE_FAILED'].[LogicalResourceId,ResourceStatusReason]" --output text --profile espoem --region eu-north-1
   ```

   The usual cause is a resource Express still holds (the load balancer and its security group in the stack's subnets). The teardown sweeps them and retries by itself; if three attempts fail, a leftover is untagged or refused: find it with the next command, delete it by hand, rerun.

3. Leftovers remain after a successful stack delete (the report's `leftoversRemaining`): rerun. If they stay, list them by tag and delete them by hand (rules before target groups before the load balancer before security groups):

   ```sh
   aws elbv2 describe-load-balancers --query "LoadBalancers[?contains(LoadBalancerName, 'ecs-express')].[LoadBalancerArn,State.Code]" --output text --profile espoem --region eu-north-1
   aws ec2 describe-security-groups --filters Name=tag:project,Values=teleward --query 'SecurityGroups[].[GroupId,GroupName]' --output text --profile espoem --region eu-north-1
   aws acm list-certificates --query 'CertificateSummaryList[].[CertificateArn,DomainName]' --output text --profile espoem --region eu-north-1
   aws cloudwatch describe-alarms --alarm-name-prefix TargetTracking --query 'MetricAlarms[].AlarmName' --output text --profile espoem --region eu-north-1
   ```

   Express also leaves a certificate and the target-tracking alarms of its scaling policy; the teardown finds them by tag and in the stack outputs `ManagedCertificateArns` and `ManagedAlarmArns` and deletes them. The teardown role may delete only resources tagged `project=teleward`. If Express did not copy the tag onto one of them (the first deployment shows whether it does), the teardown fails with `AccessDenied` on that resource and exits 1: delete it by hand with the owner's session, using the commands above (`aws elbv2 delete-rule`, `delete-target-group`, `delete-load-balancer`, `aws ec2 delete-security-group`, `aws acm delete-certificate`, `aws cloudwatch delete-alarms`). Do not touch resources of other projects in the account: the shared Express load balancer is deleted only when no other service uses it, and the script skips it with a warning (exit 1) otherwise.

4. The snapshot step failed: the stack is kept on purpose (nothing is deleted without a snapshot). Check `aws rds describe-db-snapshots --db-snapshot-identifier <id>`; if the database is gone already there is nothing to save.
5. Last resort, to stop the bill: delete the stack in the console, then the load balancer and the RDS instance by hand, and check the cost report (step 10) the next day.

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
```

(With Podman, set `CONTAINER_ENGINE=podman` for the image script and use `podman build`.) The Cognito subset of the end-to-end tests cannot run against floci in remote mode: floci's hosted login never asks for the TOTP code, and the remote tests assert that it does. Only a real deployment can show: that Express accepts the extra task security group and copies the `project` tag onto its load balancer, target groups, security groups, certificate and alarms (the tag-scoped teardown role depends on it), that listener-rule priority 10,000 and up does not collide, that the Application Signals layer reaches X-Ray through the interface endpoint, that the distro's own propagators and flush carry the `provider.upsert` and `alert.notify` spans into X-Ray under the incoming trace id (the functions set no OTLP endpoint there), the Express endpoint and listener rule behaviour (the stack's host assumptions), the shape of the `ECSManagedResourceArns` attributes the teardown reads, that the WebSocket survives the ALB, the real hosted login's TOTP prompt, and the EventBridge to SQS to Lambda pipeline. Each has a smoke step or a check above; none has run yet.
