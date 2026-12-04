// The IAM documents the one-time OIDC bootstrap creates (scripts/aws-bootstrap-oidc.ts, docs/runbooks/production.md).
// Pure functions, so a test can read every statement before anyone runs the bootstrap.
export const REGION = 'eu-north-1';
export const REPOSITORY = 'espoem/teleward';
export const OIDC_HOST = 'token.actions.githubusercontent.com';
export const DEPLOY_ROLE_NAME = 'teleward-github-deploy';
export const TEARDOWN_ROLE_NAME = 'teleward-github-teardown';
/** The qualifier `cdk bootstrap` uses unless told otherwise; its roles are the only ones the deploy role may assume. */
export const CDK_QUALIFIER = 'hnb659fds';
/** The account that publishes AWS's ADOT Application Signals Lambda layers (unverified for eu-north-1 until the first deploy). */
export const ADOT_LAYER_PUBLISHER = '615299751070';

export interface Statement {
	Sid: string;
	Effect: 'Allow' | 'Deny';
	Action?: string[];
	NotAction?: string[];
	Resource: string[] | string;
	Condition?: Record<string, Record<string, string | string[]>>;
}

export interface PolicyDocument {
	Version: '2012-10-17';
	Statement: Statement[];
}

const ACCOUNT = /^\d{12}$/;
const assertAccount = (account: string) => {
	if (!ACCOUNT.test(account)) throw new Error('The account id must be 12 digits');
};

export const providerArn = (account: string) => `arn:aws:iam::${account}:oidc-provider/${OIDC_HOST}`;

/**
 * Who may assume a role: a GitHub Actions run of this repository, in exactly the one subject. The audience is pinned
 * too. `subject` is `environment:production` for the deploy role, and the branch ref for the nightly teardown.
 */
export function trustPolicy(account: string, subject: string): PolicyDocument & { Statement: Statement[] } {
	assertAccount(account);
	if (!/^(environment:[a-z][a-z0-9-]*|ref:refs\/heads\/[A-Za-z0-9._-]+)$/.test(subject))
		throw new Error('Unsupported subject');
	return {
		Version: '2012-10-17',
		Statement: [
			{
				Sid: 'GitHubActionsOidc',
				Effect: 'Allow',
				Action: ['sts:AssumeRoleWithWebIdentity'],
				Resource: '*',
				Condition: {
					StringEquals: {
						[`${OIDC_HOST}:aud`]: 'sts.amazonaws.com',
						[`${OIDC_HOST}:sub`]: `repo:${REPOSITORY}:${subject}`,
					},
				},
			},
		],
	};
}

const regionLock = (): Statement => ({
	Sid: 'OnlyEuNorth1',
	Effect: 'Deny',
	// IAM and STS are global; everything else must be asked of eu-north-1.
	NotAction: ['sts:*', 'iam:*'],
	Resource: '*',
	Condition: { StringNotEquals: { 'aws:RequestedRegion': REGION } },
});

const arn = (service: string, account: string, resource: string) =>
	`arn:aws:${service}:${REGION}:${account}:${resource}`;

/**
 * What a deploy needs, and nothing more. CloudFormation and the resources of the stacks are touched by the CDK
 * bootstrap roles (which the deploy role may only assume); this role itself pushes images, reads the stack outputs
 * and runs the post-deploy smoke steps against the pool, the bus and the queues of `teleward-*` stacks.
 */
export function deployPolicy(account: string): PolicyDocument {
	assertAccount(account);
	const project = { StringEquals: { 'aws:ResourceTag/project': 'teleward' } };
	return {
		Version: '2012-10-17',
		Statement: [
			regionLock(),
			{
				Sid: 'AssumeTheCdkBootstrapRoles',
				Effect: 'Allow',
				Action: ['sts:AssumeRole'],
				Resource: [`arn:aws:iam::${account}:role/cdk-${CDK_QUALIFIER}-*-role-${account}-${REGION}`],
			},
			{ Sid: 'EcrLogin', Effect: 'Allow', Action: ['ecr:GetAuthorizationToken'], Resource: '*' },
			{
				Sid: 'EcrPushTelewardRepositories',
				Effect: 'Allow',
				Action: [
					'ecr:BatchCheckLayerAvailability',
					'ecr:BatchGetImage',
					'ecr:CompleteLayerUpload',
					'ecr:DescribeImages',
					'ecr:GetDownloadUrlForLayer',
					'ecr:InitiateLayerUpload',
					'ecr:PutImage',
					'ecr:UploadLayerPart',
				],
				Resource: [arn('ecr', account, 'repository/teleward/*')],
			},
			{
				// Resolves the newest AWS-published Application Signals layer at deploy time; the account is the layer's publisher.
				Sid: 'FindTheAdotLayer',
				Effect: 'Allow',
				Action: ['lambda:ListLayerVersions'],
				Resource: [arn('lambda', ADOT_LAYER_PUBLISHER, 'layer:AWSOpenTelemetryDistroJs')],
			},
			{
				// Names only, never values: the deploy checks the secret parameters exist before it starts.
				Sid: 'CheckSecretParametersExist',
				Effect: 'Allow',
				Action: ['ssm:DescribeParameters'],
				Resource: '*',
			},
			{
				Sid: 'ReadStackOutputs',
				Effect: 'Allow',
				Action: ['cloudformation:DescribeStacks', 'cloudformation:DescribeStackEvents'],
				Resource: [arn('cloudformation', account, 'stack/teleward-*/*')],
			},
			{
				Sid: 'SmokeCognito',
				Effect: 'Allow',
				Action: [
					'cognito-idp:AdminAddUserToGroup',
					'cognito-idp:AdminCreateUser',
					'cognito-idp:AdminDeleteUser',
					'cognito-idp:AdminGetUser',
					'cognito-idp:AdminInitiateAuth',
					'cognito-idp:AdminRespondToAuthChallenge',
					'cognito-idp:AdminSetUserMFAPreference',
					'cognito-idp:AdminSetUserPassword',
					'cognito-idp:DescribeUserPool',
					'cognito-idp:ListUserPoolClients',
					'cognito-idp:UpdateUserPool',
				],
				Resource: [arn('cognito-idp', account, 'userpool/*')],
				Condition: project,
			},
			{
				Sid: 'SmokePipeline',
				Effect: 'Allow',
				Action: ['events:PutEvents'],
				Resource: [arn('events', account, 'event-bus/teleward-*')],
			},
			{
				Sid: 'SmokeQueues',
				Effect: 'Allow',
				Action: [
					'sqs:GetQueueAttributes',
					'sqs:PurgeQueue',
					'sqs:ReceiveMessage',
					'sqs:DeleteMessage',
					'sqs:StartMessageMoveTask',
				],
				Resource: [arn('sqs', account, 'teleward-*')],
			},
		],
	};
}

/**
 * What the nightly teardown needs: delete `teleward-*` stacks, snapshot their database and remove the Express Mode
 * leftovers. Everything it can delete is named by prefix or limited by tag where the service supports it; the
 * Express-managed load balancer resources have no teleward name, so those are limited by region and account only.
 */
export function teardownPolicy(account: string): PolicyDocument {
	assertAccount(account);
	return {
		Version: '2012-10-17',
		Statement: [
			regionLock(),
			{
				Sid: 'StacksOfTheProject',
				Effect: 'Allow',
				Action: ['cloudformation:DeleteStack', 'cloudformation:DescribeStacks'],
				Resource: [arn('cloudformation', account, 'stack/teleward-*/*')],
			},
			{ Sid: 'ListStacks', Effect: 'Allow', Action: ['cloudformation:DescribeStacks'], Resource: '*' },
			{
				Sid: 'PassTheCdkExecutionRole',
				Effect: 'Allow',
				Action: ['iam:PassRole'],
				Resource: [`arn:aws:iam::${account}:role/cdk-${CDK_QUALIFIER}-cfn-exec-role-${account}-${REGION}`],
				Condition: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
			},
			{
				Sid: 'SnapshotTheDatabase',
				Effect: 'Allow',
				Action: ['rds:CreateDBSnapshot', 'rds:AddTagsToResource'],
				Resource: [arn('rds', account, 'db:teleward-*'), arn('rds', account, 'snapshot:teleward-*')],
			},
			{
				Sid: 'DescribeTheDatabase',
				Effect: 'Allow',
				Action: ['rds:DescribeDBInstances', 'rds:DescribeDBSnapshots'],
				Resource: '*',
			},
			{
				Sid: 'FindAndRemoveExpressLeftovers',
				Effect: 'Allow',
				Action: [
					'ec2:DescribeSecurityGroups',
					'elasticloadbalancing:DescribeListeners',
					'elasticloadbalancing:DescribeLoadBalancers',
					'elasticloadbalancing:DescribeRules',
					'elasticloadbalancing:DescribeTargetGroups',
					'logs:DescribeLogGroups',
				],
				Resource: '*',
			},
			{
				Sid: 'DeleteExpressLeftovers',
				Effect: 'Allow',
				Action: [
					'ec2:DeleteSecurityGroup',
					'elasticloadbalancing:DeleteLoadBalancer',
					'elasticloadbalancing:DeleteRule',
					'elasticloadbalancing:DeleteTargetGroup',
				],
				Resource: [
					arn('ec2', account, 'security-group/*'),
					arn('elasticloadbalancing', account, 'loadbalancer/app/*'),
					arn('elasticloadbalancing', account, 'listener-rule/app/*'),
					arn('elasticloadbalancing', account, 'targetgroup/*'),
				],
			},
			{
				Sid: 'DeleteExpressLogGroups',
				Effect: 'Allow',
				Action: ['logs:DeleteLogGroup'],
				Resource: [arn('logs', account, 'log-group:/aws/ecs/*'), arn('logs', account, 'log-group:/teleward/*')],
			},
		],
	};
}

export interface Plan {
	account: string;
	provider: { url: string; audience: string; arn: string };
	roles: { name: string; trust: PolicyDocument; policy: PolicyDocument; subject: string }[];
}

/** Everything the bootstrap would create. The teardown role is optional: it exists only for the nightly schedule. */
export function buildPlan(account: string, options: { teardownRole: boolean }): Plan {
	const roles: Plan['roles'] = [
		{
			name: DEPLOY_ROLE_NAME,
			subject: 'environment:production',
			trust: trustPolicy(account, 'environment:production'),
			policy: deployPolicy(account),
		},
	];
	if (options.teardownRole) {
		roles.push({
			name: TEARDOWN_ROLE_NAME,
			subject: 'ref:refs/heads/main',
			trust: trustPolicy(account, 'ref:refs/heads/main'),
			policy: teardownPolicy(account),
		});
	}
	return {
		account,
		provider: { url: `https://${OIDC_HOST}`, audience: 'sts.amazonaws.com', arn: providerArn(account) },
		roles,
	};
}
