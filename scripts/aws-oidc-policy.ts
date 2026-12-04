// The IAM documents the one-time OIDC bootstrap creates (scripts/aws-bootstrap-oidc.ts, docs/runbooks/production.md).
// Pure functions, so a test can read every statement before anyone runs the bootstrap, and `aws accessanalyzer
// validate-policy` can check each document offline (the runbook lists the command).
export const REGION = 'eu-north-1';
export const REPOSITORY = 'espoem/teleward';
const OIDC_HOST = 'token.actions.githubusercontent.com';
const DEPLOY_ROLE_NAME = 'teleward-github-deploy';
const TEARDOWN_ROLE_NAME = 'teleward-github-teardown';
/** The qualifier `cdk bootstrap` uses unless told otherwise; its roles are the only ones the deploy role may assume. */
const CDK_QUALIFIER = 'hnb659fds';
/**
 * The account that publishes AWS's ADOT Application Signals Lambda layers. The layer version is pinned in the CDK app
 * (infra/cdk/lib/teleward-app.ts); the stack only reads it (`lambda:GetLayerVersion`), nothing lists it.
 */
export const ADOT_LAYER_PUBLISHER = '615299751070';
/** The environment of the deploy role: a required reviewer, and deployments from `main` only (runbook step 4). */
export const DEPLOY_SUBJECT = 'environment:production';
/** The environment of the teardown role: no reviewer (the schedule cannot wait for one), `main` only. */
export const TEARDOWN_SUBJECT = 'environment:production-teardown';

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

/** A role's trust policy: a statement names a principal and takes no resource (IAM rejects `Resource` here). */
export interface TrustStatement {
	Sid: string;
	Effect: 'Allow';
	Principal: { Federated: string };
	Action: string[];
	Condition: Record<string, Record<string, string>>;
}

export interface TrustDocument {
	Version: '2012-10-17';
	Statement: TrustStatement[];
}

const ACCOUNT = /^\d{12}$/;
const assertAccount = (account: string) => {
	if (!ACCOUNT.test(account)) throw new Error('The account id must be 12 digits');
};

const providerArn = (account: string) => `arn:aws:iam::${account}:oidc-provider/${OIDC_HOST}`;

/**
 * Who may assume a role: a GitHub Actions run of this repository, in exactly the one deployment environment, through
 * the account's GitHub OIDC provider. The audience is pinned too. Both subjects are environments, and each
 * environment is limited to `main` by its deployment branch policy (docs/runbooks/production.md, step 4).
 */
export function trustPolicy(account: string, subject: string): TrustDocument {
	assertAccount(account);
	if (!/^environment:[a-z][a-z0-9-]*$/.test(subject)) throw new Error('Unsupported subject');
	return {
		Version: '2012-10-17',
		Statement: [
			{
				Sid: 'GitHubActionsOidc',
				Effect: 'Allow',
				Principal: { Federated: providerArn(account) },
				Action: ['sts:AssumeRoleWithWebIdentity'],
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

const cdkRole = (account: string, kind: string) =>
	`arn:aws:iam::${account}:role/cdk-${CDK_QUALIFIER}-${kind}-role-${account}-${REGION}`;

const project = { StringEquals: { 'aws:ResourceTag/project': 'teleward' } };

/**
 * What a deploy needs, and nothing more. CloudFormation and the resources of the stacks are touched by the CDK
 * bootstrap roles (which the deploy role may only assume, by name, in this account and region); this role itself
 * pushes images, reads the stack outputs and runs the post-deploy smoke steps against the pool, the bus and the
 * queues of `teleward-*` stacks. The CDK execution role is the scoped policy of `executionPolicies`, not an
 * administrator.
 */
export function deployPolicy(account: string): PolicyDocument {
	assertAccount(account);
	return {
		Version: '2012-10-17',
		Statement: [
			regionLock(),
			{
				// Not the cfn-exec role: CloudFormation uses that one itself, and this role may not.
				Sid: 'AssumeTheCdkBootstrapRoles',
				Effect: 'Allow',
				Action: ['sts:AssumeRole'],
				Resource: ['deploy', 'file-publishing', 'image-publishing', 'lookup'].map((kind) => cdkRole(account, kind)),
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
					'cognito-idp:AssociateSoftwareToken',
					'cognito-idp:DescribeUserPool',
					'cognito-idp:GetUserPoolMfaConfig',
					'cognito-idp:ListUserPoolClients',
					'cognito-idp:SetUserPoolMfaConfig',
					'cognito-idp:UpdateUserPool',
					'cognito-idp:VerifySoftwareToken',
				],
				// IAM does not evaluate `aws:ResourceTag` for Cognito user pool actions (accessanalyzer validate-policy says so),
				// so the pools of this account and region are the narrowest scope there is.
				Resource: [arn('cognito-idp', account, 'userpool/*')],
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
				Action: ['sqs:GetQueueAttributes', 'sqs:PurgeQueue', 'sqs:ReceiveMessage', 'sqs:DeleteMessage'],
				Resource: [arn('sqs', account, 'teleward-*')],
			},
			{
				// The notifier writes one log line per delivered alert; the smoke reads it back to prove the valid event arrived.
				Sid: 'SmokeNotifierLog',
				Effect: 'Allow',
				Action: ['logs:FilterLogEvents'],
				// `*` also matches the `:*` stream suffix, so one entry covers the group ARN with and without it.
				Resource: [arn('logs', account, 'log-group:/teleward/*')],
			},
		],
	};
}

/**
 * What the teardown needs: delete `teleward-*` stacks, snapshot their database and remove the Express Mode leftovers.
 * Every delete is limited by the `project=teleward` tag (the stacks tag everything they can, and Express passes the
 * service tags on) or by a `teleward` name prefix, so a job holding this role cannot remove another project's load
 * balancer, security group or log group. A leftover that carries no tag is therefore not deletable here: the teardown
 * reports it and exits non-zero, and the runbook has the manual command.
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
				Resource: [cdkRole(account, 'cfn-exec')],
				Condition: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
			},
			{
				Sid: 'SnapshotTheDatabase',
				Effect: 'Allow',
				Action: ['rds:CreateDBSnapshot', 'rds:AddTagsToResource'],
				Resource: [arn('rds', account, 'db:teleward-*'), arn('rds', account, 'snapshot:teleward-*')],
			},
			{
				Sid: 'DescribeWhatItMayRemove',
				Effect: 'Allow',
				Action: [
					'acm:DescribeCertificate',
					'cloudwatch:DescribeAlarms',
					'ec2:DescribeSecurityGroups',
					'elasticloadbalancing:DescribeListeners',
					'elasticloadbalancing:DescribeLoadBalancers',
					'elasticloadbalancing:DescribeRules',
					'elasticloadbalancing:DescribeTargetGroups',
					'logs:DescribeLogGroups',
					'rds:DescribeDBInstances',
					'rds:DescribeDBSnapshots',
				],
				Resource: '*',
			},
			{
				Sid: 'DeleteTaggedExpressLeftovers',
				Effect: 'Allow',
				Action: [
					'acm:DeleteCertificate',
					'cloudwatch:DeleteAlarms',
					'ec2:DeleteSecurityGroup',
					'elasticloadbalancing:DeleteLoadBalancer',
					'elasticloadbalancing:DeleteRule',
					'elasticloadbalancing:DeleteTargetGroup',
				],
				Resource: [
					arn('acm', account, 'certificate/*'),
					arn('cloudwatch', account, 'alarm:*'),
					arn('ec2', account, 'security-group/*'),
					arn('elasticloadbalancing', account, 'loadbalancer/app/*'),
					arn('elasticloadbalancing', account, 'listener-rule/app/*'),
					arn('elasticloadbalancing', account, 'targetgroup/*'),
				],
				Condition: project,
			},
			{
				// The services log to `/teleward/*` groups the stack owns; CDK's own custom-resource Lambda functions leave
				// `/aws/lambda/teleward-*` groups; Express may leave a `/aws/ecs/teleward-*` group, which must carry the tag.
				Sid: 'DeleteLogGroupsOfTheProject',
				Effect: 'Allow',
				Action: ['logs:DeleteLogGroup'],
				Resource: [
					arn('logs', account, 'log-group:/teleward/*'),
					arn('logs', account, 'log-group:/aws/lambda/teleward-*'),
				],
			},
			{
				Sid: 'DeleteTaggedExpressLogGroups',
				Effect: 'Allow',
				Action: ['logs:DeleteLogGroup'],
				Resource: [arn('logs', account, 'log-group:/aws/ecs/teleward-*')],
				Condition: project,
			},
		],
	};
}

/**
 * The CloudFormation execution policy `cdk bootstrap --cloudformation-execution-policies` takes instead of
 * `AdministratorAccess`. It covers the services the two stacks use, scoped to `teleward` names and this region (docs/
 * adr/0016). Each managed policy holds at most 6,144 characters, so it is two documents. IAM stays narrow: roles
 * only by the `teleward-*` name, and only the AWS managed policies the stacks attach.
 */
export function executionPolicies(account: string): { name: string; document: PolicyDocument }[] {
	assertAccount(account);
	const roles = `arn:aws:iam::${account}:role/teleward-*`;
	const attachable = [
		'service-role/AmazonECSTaskExecutionRolePolicy',
		'service-role/AmazonECSInfrastructureRoleforExpressGatewayServices',
		'service-role/AWSLambdaBasicExecutionRole',
		'service-role/AWSLambdaVPCAccessExecutionRole',
		'service-role/AWSLambdaSQSQueueExecutionRole',
		'CloudWatchLambdaApplicationSignalsExecutionRolePolicy',
	].map((name) => `arn:aws:iam::aws:policy/${name}`);
	const first: Statement[] = [
		regionLock(),
		{
			Sid: 'Network',
			Effect: 'Allow',
			Action: [
				'ec2:AssociateRouteTable',
				'ec2:AttachInternetGateway',
				'ec2:AuthorizeSecurityGroupEgress',
				'ec2:AuthorizeSecurityGroupIngress',
				'ec2:CreateInternetGateway',
				'ec2:CreateRoute',
				'ec2:CreateRouteTable',
				'ec2:CreateSecurityGroup',
				'ec2:CreateSubnet',
				'ec2:CreateTags',
				'ec2:CreateVpc',
				'ec2:CreateVpcEndpoint',
				'ec2:DeleteInternetGateway',
				'ec2:DeleteRoute',
				'ec2:DeleteRouteTable',
				'ec2:DeleteSecurityGroup',
				'ec2:DeleteSubnet',
				'ec2:DeleteTags',
				'ec2:DeleteVpc',
				'ec2:DeleteVpcEndpoints',
				'ec2:DescribeAvailabilityZones',
				'ec2:DescribeInternetGateways',
				'ec2:DescribeNetworkInterfaces',
				'ec2:DescribeRouteTables',
				'ec2:DescribeSecurityGroupRules',
				'ec2:DescribeSecurityGroups',
				'ec2:DescribeSubnets',
				'ec2:DescribeVpcAttribute',
				'ec2:DescribeVpcEndpoints',
				'ec2:DescribeVpcs',
				'ec2:DetachInternetGateway',
				'ec2:DisassociateRouteTable',
				'ec2:ModifySubnetAttribute',
				'ec2:ModifyVpcAttribute',
				'ec2:ModifyVpcEndpoint',
				'ec2:RevokeSecurityGroupEgress',
				'ec2:RevokeSecurityGroupIngress',
			],
			Resource: '*',
		},
		{
			Sid: 'Database',
			Effect: 'Allow',
			Action: [
				'rds:AddTagsToResource',
				'rds:CreateDBInstance',
				'rds:CreateDBSubnetGroup',
				'rds:DeleteDBInstance',
				'rds:DeleteDBSubnetGroup',
				'rds:DescribeDBInstances',
				'rds:DescribeDBSubnetGroups',
				'rds:ListTagsForResource',
				'rds:ModifyDBInstance',
				'rds:ModifyDBSubnetGroup',
				'rds:RemoveTagsFromResource',
			],
			Resource: [
				arn('rds', account, 'db:teleward-*'),
				arn('rds', account, 'subgrp:*'),
				arn('rds', account, 'og:*'),
				arn('rds', account, 'pg:*'),
			],
		},
		{
			// The RDS storage is encrypted with the AWS managed key; RDS asks for a grant on it for this account.
			Sid: 'DatabaseKey',
			Effect: 'Allow',
			Action: ['kms:CreateGrant', 'kms:DescribeKey'],
			Resource: arn('kms', account, 'key/*'),
			Condition: { StringEquals: { 'kms:ViaService': `rds.${REGION}.amazonaws.com` } },
		},
		{
			Sid: 'Containers',
			Effect: 'Allow',
			Action: [
				'ecr:CreateRepository',
				'ecr:DeleteRepository',
				'ecr:BatchDeleteImage',
				'ecr:DescribeRepositories',
				'ecr:ListTagsForResource',
				'ecr:PutImageScanningConfiguration',
				'ecr:PutImageTagMutability',
				'ecr:PutLifecyclePolicy',
				'ecr:DeleteLifecyclePolicy',
				'ecr:GetLifecyclePolicy',
				'ecr:ListImages',
				'ecr:TagResource',
				'ecr:UntagResource',
			],
			Resource: arn('ecr', account, 'repository/teleward/*'),
		},
		{
			Sid: 'Ecs',
			Effect: 'Allow',
			Action: [
				'ecs:CreateCluster',
				'ecs:CreateExpressGatewayService',
				'ecs:DeleteCluster',
				'ecs:DeleteExpressGatewayService',
				'ecs:DescribeClusters',
				'ecs:DescribeExpressGatewayService',
				'ecs:DescribeServices',
				'ecs:ListTagsForResource',
				'ecs:TagResource',
				'ecs:UntagResource',
				'ecs:UpdateExpressGatewayService',
			],
			Resource: '*',
		},
		{
			Sid: 'ListenerRules',
			Effect: 'Allow',
			Action: [
				'elasticloadbalancing:AddTags',
				'elasticloadbalancing:CreateRule',
				'elasticloadbalancing:DeleteRule',
				'elasticloadbalancing:DescribeListeners',
				'elasticloadbalancing:DescribeRules',
				'elasticloadbalancing:DescribeTags',
				'elasticloadbalancing:ModifyRule',
				'elasticloadbalancing:RemoveTags',
				'elasticloadbalancing:SetRulePriorities',
			],
			Resource: '*',
		},
	];
	const second: Statement[] = [
		regionLock(),
		{
			Sid: 'Roles',
			Effect: 'Allow',
			Action: [
				'iam:CreateRole',
				'iam:DeleteRole',
				'iam:DeleteRolePolicy',
				'iam:DetachRolePolicy',
				'iam:GetRole',
				'iam:GetRolePolicy',
				'iam:ListAttachedRolePolicies',
				'iam:ListRolePolicies',
				'iam:PutRolePolicy',
				'iam:TagRole',
				'iam:UntagRole',
				'iam:UpdateAssumeRolePolicy',
			],
			Resource: roles,
		},
		{
			// Only the AWS managed policies the stacks use may be attached, so a role cannot be given more than they hold.
			Sid: 'AttachTheManagedPoliciesTheStacksUse',
			Effect: 'Allow',
			Action: ['iam:AttachRolePolicy'],
			Resource: roles,
			Condition: { ArnEquals: { 'iam:PolicyARN': attachable } },
		},
		{
			Sid: 'PassRolesToTheirServices',
			Effect: 'Allow',
			Action: ['iam:PassRole'],
			Resource: roles,
			Condition: {
				StringEquals: {
					'iam:PassedToService': ['ecs.amazonaws.com', 'ecs-tasks.amazonaws.com', 'lambda.amazonaws.com'],
				},
			},
		},
		{
			Sid: 'ServiceLinkedRoles',
			Effect: 'Allow',
			Action: ['iam:CreateServiceLinkedRole'],
			Resource: `arn:aws:iam::${account}:role/aws-service-role/*`,
			Condition: {
				StringEquals: {
					'iam:AWSServiceName': [
						'ecs.amazonaws.com',
						'elasticloadbalancing.amazonaws.com',
						'rds.amazonaws.com',
						'ecs.application-autoscaling.amazonaws.com',
					],
				},
			},
		},
		{
			Sid: 'Functions',
			Effect: 'Allow',
			Action: [
				'lambda:AddPermission',
				'lambda:CreateEventSourceMapping',
				'lambda:CreateFunction',
				'lambda:DeleteEventSourceMapping',
				'lambda:DeleteFunction',
				'lambda:GetEventSourceMapping',
				'lambda:GetFunction',
				'lambda:GetFunctionConfiguration',
				'lambda:ListTags',
				'lambda:RemovePermission',
				'lambda:TagResource',
				'lambda:UntagResource',
				'lambda:UpdateEventSourceMapping',
				'lambda:UpdateFunctionCode',
				'lambda:UpdateFunctionConfiguration',
			],
			Resource: [arn('lambda', account, 'function:teleward-*'), arn('lambda', account, 'event-source-mapping:*')],
		},
		{
			Sid: 'ReadTheAdotLayer',
			Effect: 'Allow',
			Action: ['lambda:GetLayerVersion'],
			Resource: arn('lambda', ADOT_LAYER_PUBLISHER, 'layer:AWSOpenTelemetryDistroJs:*'),
		},
		{
			Sid: 'Messaging',
			Effect: 'Allow',
			Action: [
				'events:CreateEventBus',
				'events:DeleteEventBus',
				'events:DeleteRule',
				'events:DescribeEventBus',
				'events:DescribeRule',
				'events:ListTagsForResource',
				'events:PutRule',
				'events:PutTargets',
				'events:RemoveTargets',
				'events:TagResource',
				'events:UntagResource',
				'sqs:CreateQueue',
				'sqs:DeleteQueue',
				'sqs:GetQueueAttributes',
				'sqs:GetQueueUrl',
				'sqs:ListQueueTags',
				'sqs:SetQueueAttributes',
				'sqs:TagQueue',
				'sqs:UntagQueue',
			],
			Resource: [
				arn('events', account, 'event-bus/teleward-*'),
				arn('events', account, 'rule/teleward-*/*'),
				arn('sqs', account, 'teleward-*'),
			],
		},
		{
			Sid: 'Identity',
			Effect: 'Allow',
			Action: [
				'cognito-idp:CreateGroup',
				'cognito-idp:CreateResourceServer',
				'cognito-idp:CreateUserPool',
				'cognito-idp:CreateUserPoolClient',
				'cognito-idp:CreateUserPoolDomain',
				'cognito-idp:DeleteGroup',
				'cognito-idp:DeleteResourceServer',
				'cognito-idp:DeleteUserPool',
				'cognito-idp:DeleteUserPoolClient',
				'cognito-idp:DeleteUserPoolDomain',
				'cognito-idp:DescribeResourceServer',
				'cognito-idp:DescribeUserPool',
				'cognito-idp:DescribeUserPoolClient',
				'cognito-idp:DescribeUserPoolDomain',
				'cognito-idp:GetGroup',
				'cognito-idp:GetUserPoolMfaConfig',
				'cognito-idp:SetUserPoolMfaConfig',
				'cognito-idp:TagResource',
				'cognito-idp:UpdateGroup',
				'cognito-idp:UpdateResourceServer',
				'cognito-idp:UpdateUserPool',
				'cognito-idp:UpdateUserPoolClient',
			],
			// The domain actions name the pool; creating a pool has no ARN yet.
			Resource: '*',
		},
		{
			Sid: 'LogGroups',
			Effect: 'Allow',
			Action: [
				'logs:CreateLogGroup',
				'logs:DescribeLogGroups',
				'logs:DeleteLogGroup',
				'logs:DeleteRetentionPolicy',
				'logs:ListTagsForResource',
				'logs:PutRetentionPolicy',
				'logs:TagResource',
			],
			Resource: [
				arn('logs', account, 'log-group:/teleward/*'),
				arn('logs', account, 'log-group:/aws/lambda/teleward-*'),
				arn('logs', account, 'log-group::log-stream:'),
			],
		},
		{
			// CloudFormation resolves `{{resolve:ssm-secure:/teleward/database-password}}` with these credentials.
			Sid: 'ReadTheDatabasePassword',
			Effect: 'Allow',
			Action: ['ssm:GetParameter', 'ssm:GetParameters'],
			Resource: arn('ssm', account, 'parameter/teleward/*'),
		},
		{
			Sid: 'ReadTheAssetBucket',
			Effect: 'Allow',
			Action: ['s3:GetObject'],
			Resource: `arn:aws:s3:::cdk-${CDK_QUALIFIER}-assets-${account}-${REGION}/*`,
		},
	];
	return [
		{ name: 'teleward-cdk-execution-infrastructure', document: { Version: '2012-10-17', Statement: first } },
		{ name: 'teleward-cdk-execution-services', document: { Version: '2012-10-17', Statement: second } },
	];
}

export interface Plan {
	account: string;
	provider: { url: string; audience: string; arn: string };
	roles: { name: string; trust: TrustDocument; policy: PolicyDocument; subject: string }[];
	/** Customer managed policies for `cdk bootstrap --cloudformation-execution-policies` (their ARNs are in the runbook). */
	executionPolicies: { name: string; arn: string; document: PolicyDocument }[];
}

/** Everything the bootstrap would create. The teardown role is optional: it exists only for the scheduled teardown. */
export function buildPlan(account: string, options: { teardownRole: boolean }): Plan {
	const roles: Plan['roles'] = [
		{
			name: DEPLOY_ROLE_NAME,
			subject: DEPLOY_SUBJECT,
			trust: trustPolicy(account, DEPLOY_SUBJECT),
			policy: deployPolicy(account),
		},
	];
	if (options.teardownRole) {
		roles.push({
			name: TEARDOWN_ROLE_NAME,
			subject: TEARDOWN_SUBJECT,
			trust: trustPolicy(account, TEARDOWN_SUBJECT),
			policy: teardownPolicy(account),
		});
	}
	return {
		account,
		provider: { url: `https://${OIDC_HOST}`, audience: 'sts.amazonaws.com', arn: providerArn(account) },
		roles,
		executionPolicies: executionPolicies(account).map(({ name, document }) => ({
			name,
			arn: `arn:aws:iam::${account}:policy/${name}`,
			document,
		})),
	};
}
