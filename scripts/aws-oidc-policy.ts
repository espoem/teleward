// The IAM documents the one-time OIDC bootstrap creates (scripts/aws-bootstrap-oidc.ts, docs/runbooks/production.md).
// Pure functions, so a test can read every statement before anyone runs the bootstrap, and `aws accessanalyzer
// validate-policy` can check each document offline (the runbook lists the command).
export const REGION = 'eu-north-1';
export const REPOSITORY = 'espoem/teleward';
/**
 * The `sub` claim prefix GitHub sends for this repository. The repository uses the immutable subject format
 * (`gh api repos/espoem/teleward/actions/oidc/customization/sub` shows `use_immutable_subject: true`), which names the
 * owner and the repository by name and numeric id, so a renamed or recreated repository cannot match.
 */
export const SUBJECT_PREFIX = 'repo:espoem@16621517/teleward@1475822009';
const OIDC_HOST = 'token.actions.githubusercontent.com';
export const DEPLOY_ROLE_NAME = 'teleward-github-deploy';
export const TEARDOWN_ROLE_NAME = 'teleward-github-teardown';
/**
 * The CDK bootstrap qualifier and toolkit stack of this project (infra/cdk/cdk.json uses the same two values). They
 * are not the defaults, so a second CDK project in the account (proxyloom) has its own bootstrap roles and bucket and
 * the deploy role of this repository cannot reach them. The qualifier cannot be changed cheaply after the bootstrap.
 */
export const CDK_QUALIFIER = 'tlward';
export const TOOLKIT_STACK_NAME = 'teleward-toolkit';
/** The managed policy every IAM role of the stacks must carry as its permissions boundary (created by the bootstrap). */
export const BOUNDARY_POLICY_NAME = 'teleward-boundary';
/**
 * The account that publishes AWS's ADOT Application Signals Lambda layers. The layer version is pinned in the CDK app
 * (infra/cdk/lib/teleward-app.ts); the stack only reads it (`lambda:GetLayerVersion`), nothing lists it.
 */
export const ADOT_LAYER_PUBLISHER = '615299751070';
/** The environment of the deploy role: a required reviewer, and deployments from `main` only (runbook step 4). */
export const DEPLOY_SUBJECT = 'environment:production';
/** The workflow files that may assume each role, from `main` only (the `job_workflow_ref` claim). */
export const DEPLOY_WORKFLOW = 'deploy.yml';
export const TEARDOWN_WORKFLOW = 'teardown.yml';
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
 * Who may assume a role: a GitHub Actions run of this repository, in exactly the one deployment environment, of
 * exactly one workflow file on `main`, through the account's GitHub OIDC provider. The audience is pinned too. The
 * environment's branch policy (runbook step 5) is a second lock; this one is in the role itself, so a branch that
 * declares the environment, or a different workflow file on `main`, is refused by AWS without any GitHub setting.
 */
export function trustPolicy(account: string, subject: string, workflow: string): TrustDocument {
	assertAccount(account);
	if (!/^environment:[a-z][a-z0-9-]*$/.test(subject)) throw new Error('Unsupported subject');
	if (!/^[a-z][a-z0-9-]*\.yml$/.test(workflow)) throw new Error('Unsupported workflow file');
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
						[`${OIDC_HOST}:sub`]: `${SUBJECT_PREFIX}:${subject}`,
						[`${OIDC_HOST}:ref`]: 'refs/heads/main',
						[`${OIDC_HOST}:job_workflow_ref`]: `${REPOSITORY}/.github/workflows/${workflow}@refs/heads/main`,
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

export const boundaryArn = (account: string) => `arn:aws:iam::${account}:policy/${BOUNDARY_POLICY_NAME}`;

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
				Resource: ['deploy', 'file-publishing', 'image-publishing'].map((kind) => cdkRole(account, kind)),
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
				// The deploy refuses to start unless the role that tears the stack down again exists (deploy.yml, `armed`).
				Sid: 'ConfirmTheTeardownRoleExists',
				Effect: 'Allow',
				Action: ['iam:GetRole'],
				Resource: [`arn:aws:iam::${account}:role/${TEARDOWN_ROLE_NAME}`],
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
				Action: ['cloudformation:DeleteStack', 'cloudformation:DescribeStacks', 'cloudformation:ListStackResources'],
				Resource: [arn('cloudformation', account, 'stack/teleward-*/*')],
			},
			{
				// DescribeStacks without a stack name is authorised as ListStacks; the teardown lists every stack of the project.
				Sid: 'ListStacks',
				Effect: 'Allow',
				Action: ['cloudformation:DescribeStacks', 'cloudformation:ListStacks'],
				Resource: '*',
			},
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
					'ec2:DescribeNetworkInterfaces',
					'ec2:DescribeSecurityGroups',
					'elasticloadbalancing:DescribeListeners',
					'elasticloadbalancing:DescribeLoadBalancers',
					'elasticloadbalancing:DescribeRules',
					'elasticloadbalancing:DescribeTargetGroups',
					'logs:DescribeLogGroups',
					// The sweep finds Express resources by tag, because a deleted or half-created stack has no outputs.
					'tag:GetResources',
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
				// Lambda sometimes leaves a deleted VPC function's interface `available` for longer than the delete attempts,
				// and it holds the subnet and the security group. An interface carries no project tag; the script deletes only
				// `available` ones described `AWS Lambda VPC ENI-teleward-<stage>-…`, and an attached one cannot be deleted.
				Sid: 'DeleteDetachedFunctionInterfaces',
				Effect: 'Allow',
				Action: ['ec2:DeleteNetworkInterface'],
				Resource: [arn('ec2', account, 'network-interface/*')],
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
	const boundary = boundaryArn(account);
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
				'ec2:CreateVpc',
				'ec2:CreateVpcEndpoint',
				'ec2:DeleteRoute',
				'ec2:DescribeAccountAttributes',
				'ec2:DescribeAvailabilityZones',
				'ec2:DescribeInternetGateways',
				'ec2:DescribeNetworkInterfaces',
				'ec2:DescribePrefixLists',
				'ec2:DescribeRouteTables',
				'ec2:DescribeSecurityGroupRules',
				'ec2:DescribeSecurityGroups',
				'ec2:DescribeSubnets',
				'ec2:DescribeVpcAttribute',
				'ec2:DescribeVpcEndpointServices',
				'ec2:DescribeVpcEndpoints',
				'ec2:DescribeVpcs',
				'ec2:DetachInternetGateway',
				'ec2:DisassociateRouteTable',
				'ec2:ModifySubnetAttribute',
				'ec2:ModifyVpcAttribute',
				'ec2:ModifyVpcEndpoint',
				'ec2:ReplaceRoute',
				'ec2:ReplaceRouteTableAssociation',
				'ec2:UpdateSecurityGroupRuleDescriptionsEgress',
				'ec2:UpdateSecurityGroupRuleDescriptionsIngress',
			],
			Resource: '*',
		},
		{
			// The deletes that IAM can limit by tag are limited to what carries `project=teleward` (CloudFormation tags what
			// it creates with the stack's tags), so a stack cannot delete another project's VPC or security group.
			Sid: 'NetworkDeletesOfTheProject',
			Effect: 'Allow',
			Action: [
				'ec2:DeleteInternetGateway',
				'ec2:DeleteTags',
				'ec2:DeleteRouteTable',
				'ec2:DeleteSecurityGroup',
				'ec2:DeleteSubnet',
				'ec2:DeleteVpc',
				'ec2:DeleteVpcEndpoints',
				'ec2:RevokeSecurityGroupEgress',
				'ec2:RevokeSecurityGroupIngress',
			],
			Resource: '*',
			Condition: project,
		},
		{
			// Every deploy pass rewrites `expires-at`, so CloudFormation retags the project's own network resources. The
			// `project` tag itself cannot change: a resource stays in its project.
			Sid: 'RetagTheProject',
			Effect: 'Allow',
			Action: ['ec2:CreateTags'],
			Resource: '*',
			Condition: {
				StringEquals: { 'aws:ResourceTag/project': 'teleward' },
				StringEqualsIfExists: { 'aws:RequestTag/project': 'teleward' },
			},
		},
		{
			// Tags are written only while a resource is created: the tag cannot be put on another project's resource to make
			// the teardown role's tag condition match it.
			Sid: 'TagWhileCreating',
			Effect: 'Allow',
			Action: ['ec2:CreateTags'],
			Resource: '*',
			Condition: {
				StringEquals: {
					'ec2:CreateAction': [
						'CreateInternetGateway',
						'CreateRouteTable',
						'CreateSecurityGroup',
						'CreateSubnet',
						'CreateVpc',
						'CreateVpcEndpoint',
					],
				},
			},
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
				'ecr:GetRepositoryPolicy',
				'ecr:SetRepositoryPolicy',
				'ecr:DeleteRepositoryPolicy',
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
				'ecs:UpdateCluster',
				'ecs:UpdateClusterSettings',
				'ecs:PutClusterCapacityProviders',
				'ecs:RegisterTaskDefinition',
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
				'cognito-idp:UntagResource',
				'cognito-idp:ListTagsForResource',
				'cognito-idp:UpdateGroup',
				'cognito-idp:UpdateResourceServer',
				'cognito-idp:UpdateUserPool',
				'cognito-idp:UpdateUserPoolClient',
			],
			// The domain actions name the pool; creating a pool has no ARN yet.
			Resource: '*',
		},
	];
	const second: Statement[] = [
		regionLock(),
		{
			// A role may be created, and its policies and trust written, only while it carries the project's permissions
			// boundary, so nothing a stack creates can hold more than the boundary allows (an inline `Action: *` included).
			Sid: 'RolesWithTheBoundary',
			Effect: 'Allow',
			Action: [
				'iam:CreateRole',
				'iam:DeleteRole',
				'iam:DeleteRolePolicy',
				'iam:DetachRolePolicy',
				'iam:PutRolePermissionsBoundary',
				'iam:PutRolePolicy',
				'iam:UpdateAssumeRolePolicy',
				'iam:UpdateRole',
			],
			Resource: roles,
			Condition: { StringEquals: { 'iam:PermissionsBoundary': boundary } },
		},
		{
			// IAM does not offer `iam:PermissionsBoundary` on tagging (service authorization reference, read 2026-12-04), so a
			// condition on it would deny the tags CDK puts on every role it creates. Tags cannot widen what a role may do.
			Sid: 'TagRoles',
			Effect: 'Allow',
			Action: ['iam:TagRole', 'iam:UntagRole'],
			Resource: roles,
		},
		{
			Sid: 'ReadRoles',
			Effect: 'Allow',
			Action: [
				'iam:GetRole',
				'iam:GetRolePolicy',
				'iam:ListAttachedRolePolicies',
				'iam:ListRolePolicies',
				'iam:ListRoleTags',
			],
			Resource: roles,
		},
		{
			// Only the AWS managed policies the stacks use may be attached, so a role cannot be given more than they hold.
			Sid: 'AttachTheManagedPoliciesTheStacksUse',
			Effect: 'Allow',
			Action: ['iam:AttachRolePolicy'],
			Resource: roles,
			Condition: { ArnEquals: { 'iam:PolicyARN': attachable }, StringEquals: { 'iam:PermissionsBoundary': boundary } },
		},
		{
			// The boundary cannot be removed or swapped, and the bootstrap's own roles and policies cannot be written, even
			// though `teleward-github-*` matches the `teleward-*` pattern above. An explicit Deny wins over every Allow.
			Sid: 'KeepTheBoundaryAndTheBootstrapRoles',
			Effect: 'Deny',
			Action: ['iam:DeleteRolePermissionsBoundary'],
			Resource: '*',
		},
		{
			Sid: 'NoWritesOnTheBootstrapRoles',
			Effect: 'Deny',
			NotAction: ['iam:GetRole', 'iam:GetRolePolicy', 'iam:ListAttachedRolePolicies', 'iam:ListRolePolicies'],
			Resource: [
				`arn:aws:iam::${account}:role/${DEPLOY_ROLE_NAME}`,
				`arn:aws:iam::${account}:role/${TEARDOWN_ROLE_NAME}`,
				`arn:aws:iam::${account}:role/cdk-${CDK_QUALIFIER}-*`,
			],
		},
		{
			Sid: 'NoWritesOnThePolicies',
			Effect: 'Deny',
			Action: [
				'iam:CreatePolicy',
				'iam:CreatePolicyVersion',
				'iam:DeletePolicy',
				'iam:DeletePolicyVersion',
				'iam:SetDefaultPolicyVersion',
			],
			Resource: `arn:aws:iam::${account}:policy/*`,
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
			// Lambda authorizes the event source mapping calls against `*` (CloudFormation reads and deletes a mapping by its
			// id), so they cannot be scoped by ARN; a call that names a function must name one of teleward's.
			Sid: 'EventSourceMappings',
			Effect: 'Allow',
			Action: [
				'lambda:CreateEventSourceMapping',
				'lambda:DeleteEventSourceMapping',
				'lambda:GetEventSourceMapping',
				'lambda:UpdateEventSourceMapping',
			],
			Resource: '*',
			Condition: { ArnLikeIfExists: { 'lambda:FunctionArn': arn('lambda', account, 'function:teleward-*') } },
		},
		{
			Sid: 'Functions',
			Effect: 'Allow',
			Action: [
				'lambda:AddPermission',
				'lambda:CreateFunction',
				'lambda:DeleteFunction',
				'lambda:GetFunction',
				'lambda:GetFunctionConfiguration',
				// CloudFormation invokes the function of a Lambda-backed custom resource (the default security group restrictor).
				'lambda:InvokeFunction',
				'lambda:ListTags',
				'lambda:RemovePermission',
				'lambda:TagResource',
				'lambda:UntagResource',
				'lambda:UpdateFunctionCode',
				'lambda:UpdateFunctionConfiguration',
				'lambda:PublishVersion',
				'lambda:PutFunctionConcurrency',
				'lambda:DeleteFunctionConcurrency',
				'lambda:PutFunctionRecursionConfig',
				'lambda:PutRuntimeManagementConfig',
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
				'events:ListTargetsByRule',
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
				'logs:UntagResource',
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
			// Every CDK template has a rule that checks the bootstrap version, and CloudFormation reads it with these
			// credentials. Without it the first stack fails before it creates anything.
			Sid: 'ReadTheBootstrapVersion',
			Effect: 'Allow',
			Action: ['ssm:GetParameters'],
			Resource: arn('ssm', account, `parameter/cdk-bootstrap/${CDK_QUALIFIER}/version`),
		},
		{
			Sid: 'ReadTheAssetBucket',
			Effect: 'Allow',
			Action: ['s3:GetObject'],
			Resource: `arn:aws:s3:::cdk-${CDK_QUALIFIER}-assets-${account}-${REGION}/*`,
		},
	];
	const handlerReads: Statement = {
		// The read handlers of these resource types call these on every pass (each pass rewrites expires-at), whatever
		// the template sets; they only read. From the type schemas (`aws cloudformation describe-type`), 2026-12-10.
		Sid: 'HandlerReads',
		Effect: 'Allow',
		Action: [
			'cognito-idp:ListUserPoolClientSecrets',
			'ec2:DescribeInstances',
			'ec2:DescribeNetworkAcls',
			'ec2:DescribeVpcEncryptionControls',
			'ec2:DescribeVpnGateways',
			'ecs:DescribeServiceDeployments',
			'ecs:DescribeServiceRevisions',
			'ecs:DescribeTaskDefinition',
			'ecs:ListServiceDeployments',
			'lambda:GetFunctionCodeSigningConfig',
			'lambda:GetFunctionRecursionConfig',
			'lambda:GetFunctionScalingConfig',
			'lambda:GetPolicy',
			'lambda:GetRuntimeManagementConfig',
			'logs:DescribeIndexPolicies',
			'logs:DescribeResourcePolicies',
			'logs:GetDataProtectionPolicy',
			'rds:DescribeDBClusters',
			'rds:DescribeDBEngineVersions',
			'rds:DescribeDBInstanceAutomatedBackups',
			'rds:DescribeDBParameterGroups',
			'rds:DescribeEvents',
		],
		Resource: '*',
	};
	return [
		{
			name: 'teleward-cdk-execution-infrastructure',
			document: { Version: '2012-10-17', Statement: [...first, handlerReads] },
		},
		{ name: 'teleward-cdk-execution-services', document: { Version: '2012-10-17', Statement: second } },
	];
}

/**
 * The permissions boundary of every role the stacks create. A role can never hold more than this, whatever policy
 * a stack writes on it: no IAM write at all (so no new role, user or policy and no change to any bootstrap role) beyond
 * passing and service-linked roles, and no service the stacks do not use. It is created by the bootstrap, never by a
 * stack, so a stack cannot loosen it (the execution policy denies writes on every policy).
 */
export function boundaryPolicy(account: string): PolicyDocument {
	assertAccount(account);
	return {
		Version: '2012-10-17',
		Statement: [
			regionLock(),
			{
				Sid: 'WhatTheServicesOfTheStacksDo',
				Effect: 'Allow',
				Action: [
					'acm:*',
					'application-autoscaling:*',
					'cloudwatch:*',
					'ec2:*',
					'ecr:*',
					'ecs:*',
					'elasticloadbalancing:*',
					'events:PutEvents',
					'kms:Decrypt',
					'kms:DescribeKey',
					'kms:GenerateDataKey',
					'lambda:InvokeFunction',
					'logs:*',
					'sqs:*',
					'ssm:GetParameter',
					'ssm:GetParameters',
					'ssm:GetParametersByPath',
					'tag:GetResources',
					'xray:*',
				],
				Resource: '*',
			},
			{
				Sid: 'PassTheRolesOfTheStacks',
				Effect: 'Allow',
				Action: ['iam:GetRole', 'iam:PassRole'],
				Resource: `arn:aws:iam::${account}:role/teleward-*`,
			},
			{
				Sid: 'ServiceLinkedRoles',
				Effect: 'Allow',
				Action: ['iam:CreateServiceLinkedRole'],
				Resource: `arn:aws:iam::${account}:role/aws-service-role/*`,
				Condition: {
					StringEquals: {
						'iam:AWSServiceName': ['ecs.application-autoscaling.amazonaws.com', 'elasticloadbalancing.amazonaws.com'],
					},
				},
			},
			{
				Sid: 'NeverTheBootstrapRoles',
				Effect: 'Deny',
				Action: ['iam:PassRole', 'sts:AssumeRole'],
				Resource: [
					`arn:aws:iam::${account}:role/${DEPLOY_ROLE_NAME}`,
					`arn:aws:iam::${account}:role/${TEARDOWN_ROLE_NAME}`,
					`arn:aws:iam::${account}:role/cdk-${CDK_QUALIFIER}-*`,
				],
			},
		],
	};
}

export interface Plan {
	account: string;
	provider: { url: string; audience: string; arn: string };
	roles: { name: string; trust: TrustDocument; policy: PolicyDocument; subject: string }[];
	/** Customer managed policies for `cdk bootstrap --cloudformation-execution-policies` (their ARNs are in the runbook). */
	executionPolicies: { name: string; arn: string; document: PolicyDocument }[];
	/** The permissions boundary the execution policy requires on every role the stacks create. */
	boundary: { name: string; arn: string; document: PolicyDocument };
}

/** Everything the bootstrap would create. The teardown role is optional: it exists only for the scheduled teardown. */
export function buildPlan(account: string, options: { teardownRole: boolean }): Plan {
	const roles: Plan['roles'] = [
		{
			name: DEPLOY_ROLE_NAME,
			subject: DEPLOY_SUBJECT,
			trust: trustPolicy(account, DEPLOY_SUBJECT, DEPLOY_WORKFLOW),
			policy: deployPolicy(account),
		},
	];
	if (options.teardownRole) {
		roles.push({
			name: TEARDOWN_ROLE_NAME,
			subject: TEARDOWN_SUBJECT,
			trust: trustPolicy(account, TEARDOWN_SUBJECT, TEARDOWN_WORKFLOW),
			policy: teardownPolicy(account),
		});
	}
	return {
		account,
		provider: { url: `https://${OIDC_HOST}`, audience: 'sts.amazonaws.com', arn: providerArn(account) },
		roles,
		boundary: { name: BOUNDARY_POLICY_NAME, arn: boundaryArn(account), document: boundaryPolicy(account) },
		executionPolicies: executionPolicies(account).map(({ name, document }) => ({
			name,
			arn: `arn:aws:iam::${account}:policy/${name}`,
			document,
		})),
	};
}

/**
 * CloudFormation handler permissions (create, read, update, delete) for every resource type synthesized by the CDK
 * stacks (#45). `aws-oidc-policy.spec.ts` asserts that `executionPolicies()` grants every action listed here, and
 * `infra/cdk/test/teleward-stack.spec.ts` asserts that every synthesized `Resource.Type` appears as a key.
 */
export const CFN_HANDLER_ACTIONS: Readonly<Record<string, readonly string[]>> = {
	'AWS::Cognito::UserPool': [
		'cognito-idp:CreateUserPool',
		'cognito-idp:DescribeUserPool',
		'cognito-idp:UpdateUserPool',
		'cognito-idp:DeleteUserPool',
		'cognito-idp:GetUserPoolMfaConfig',
		'cognito-idp:SetUserPoolMfaConfig',
		'cognito-idp:ListTagsForResource',
		'cognito-idp:TagResource',
		'cognito-idp:UntagResource',
	],
	'AWS::Cognito::UserPoolClient': [
		'cognito-idp:CreateUserPoolClient',
		'cognito-idp:DescribeUserPoolClient',
		'cognito-idp:UpdateUserPoolClient',
		'cognito-idp:DeleteUserPoolClient',
		'cognito-idp:ListUserPoolClientSecrets',
	],
	'AWS::Cognito::UserPoolDomain': [
		'cognito-idp:CreateUserPoolDomain',
		'cognito-idp:DescribeUserPoolDomain',
		'cognito-idp:DeleteUserPoolDomain',
	],
	'AWS::Cognito::UserPoolGroup': [
		'cognito-idp:CreateGroup',
		'cognito-idp:GetGroup',
		'cognito-idp:UpdateGroup',
		'cognito-idp:DeleteGroup',
	],
	'AWS::Cognito::UserPoolResourceServer': [
		'cognito-idp:CreateResourceServer',
		'cognito-idp:DescribeResourceServer',
		'cognito-idp:UpdateResourceServer',
		'cognito-idp:DeleteResourceServer',
	],
	'AWS::EC2::InternetGateway': [
		'ec2:CreateInternetGateway',
		'ec2:DescribeInternetGateways',
		'ec2:DeleteInternetGateway',
		'ec2:CreateTags',
		'ec2:DeleteTags',
	],
	'AWS::EC2::Route': ['ec2:CreateRoute', 'ec2:ReplaceRoute', 'ec2:DeleteRoute', 'ec2:DescribeRouteTables'],
	'AWS::EC2::RouteTable': [
		'ec2:CreateRouteTable',
		'ec2:DescribeRouteTables',
		'ec2:DeleteRouteTable',
		'ec2:CreateTags',
		'ec2:DeleteTags',
	],
	'AWS::EC2::SecurityGroup': [
		'ec2:CreateSecurityGroup',
		'ec2:DescribeSecurityGroups',
		'ec2:DeleteSecurityGroup',
		'ec2:AuthorizeSecurityGroupEgress',
		'ec2:RevokeSecurityGroupEgress',
		'ec2:CreateTags',
		'ec2:DeleteTags',
	],
	'AWS::EC2::SecurityGroupEgress': [
		'ec2:AuthorizeSecurityGroupEgress',
		'ec2:RevokeSecurityGroupEgress',
		'ec2:DescribeSecurityGroups',
		'ec2:DescribeSecurityGroupRules',
		'ec2:UpdateSecurityGroupRuleDescriptionsEgress',
	],
	'AWS::EC2::SecurityGroupIngress': [
		'ec2:AuthorizeSecurityGroupIngress',
		'ec2:RevokeSecurityGroupIngress',
		'ec2:DescribeSecurityGroups',
		'ec2:DescribeSecurityGroupRules',
		'ec2:UpdateSecurityGroupRuleDescriptionsIngress',
	],
	'AWS::EC2::Subnet': [
		'ec2:CreateSubnet',
		'ec2:DescribeSubnets',
		'ec2:ModifySubnetAttribute',
		'ec2:DeleteSubnet',
		'ec2:CreateTags',
		'ec2:DeleteTags',
	],
	'AWS::EC2::SubnetRouteTableAssociation': [
		'ec2:AssociateRouteTable',
		'ec2:ReplaceRouteTableAssociation',
		'ec2:DisassociateRouteTable',
		'ec2:DescribeRouteTables',
	],
	'AWS::EC2::VPC': [
		'ec2:CreateVpc',
		'ec2:DescribeVpcs',
		'ec2:DescribeVpcAttribute',
		'ec2:ModifyVpcAttribute',
		'ec2:DeleteVpc',
		'ec2:CreateTags',
		'ec2:DeleteTags',
	],
	'AWS::EC2::VPCEndpoint': [
		'ec2:CreateVpcEndpoint',
		'ec2:DescribeVpcEndpoints',
		'ec2:DescribeVpcEndpointServices',
		'ec2:ModifyVpcEndpoint',
		'ec2:DeleteVpcEndpoints',
		'ec2:CreateTags',
		'ec2:DeleteTags',
	],
	'AWS::EC2::VPCGatewayAttachment': [
		'ec2:AttachInternetGateway',
		'ec2:DetachInternetGateway',
		'ec2:DescribeInternetGateways',
		'ec2:DescribeVpcs',
	],
	'AWS::ECR::Repository': [
		'ecr:CreateRepository',
		'ecr:DescribeRepositories',
		'ecr:DeleteRepository',
		'ecr:GetRepositoryPolicy',
		'ecr:SetRepositoryPolicy',
		'ecr:DeleteRepositoryPolicy',
		'ecr:GetLifecyclePolicy',
		'ecr:PutLifecyclePolicy',
		'ecr:DeleteLifecyclePolicy',
		'ecr:PutImageScanningConfiguration',
		'ecr:PutImageTagMutability',
		'ecr:ListImages',
		'ecr:BatchDeleteImage',
		'ecr:ListTagsForResource',
		'ecr:TagResource',
		'ecr:UntagResource',
	],
	'AWS::ECS::Cluster': [
		'ecs:CreateCluster',
		'ecs:DescribeClusters',
		'ecs:UpdateCluster',
		'ecs:UpdateClusterSettings',
		'ecs:PutClusterCapacityProviders',
		'ecs:DeleteCluster',
		'ecs:ListTagsForResource',
		'ecs:TagResource',
		'ecs:UntagResource',
	],
	'AWS::ECS::ExpressGatewayService': [
		'ecs:CreateExpressGatewayService',
		'ecs:DescribeExpressGatewayService',
		'ecs:UpdateExpressGatewayService',
		'ecs:DeleteExpressGatewayService',
		'ecs:DescribeServices',
		'ecs:DescribeServiceDeployments',
		'ecs:DescribeServiceRevisions',
		'ecs:ListServiceDeployments',
		'ecs:ListTagsForResource',
		'ecs:TagResource',
		'ecs:UntagResource',
	],
	'AWS::Events::EventBus': [
		'events:CreateEventBus',
		'events:DescribeEventBus',
		'events:DeleteEventBus',
		'events:ListTagsForResource',
		'events:TagResource',
		'events:UntagResource',
	],
	'AWS::Events::Rule': [
		'events:PutRule',
		'events:DescribeRule',
		'events:DeleteRule',
		'events:PutTargets',
		'events:ListTargetsByRule',
		'events:RemoveTargets',
	],
	'AWS::IAM::Policy': ['iam:PutRolePolicy', 'iam:GetRolePolicy', 'iam:DeleteRolePolicy'],
	'AWS::IAM::Role': [
		'iam:CreateRole',
		'iam:GetRole',
		'iam:UpdateRole',
		'iam:UpdateAssumeRolePolicy',
		'iam:DeleteRole',
		'iam:AttachRolePolicy',
		'iam:DetachRolePolicy',
		'iam:ListAttachedRolePolicies',
		'iam:ListRolePolicies',
		'iam:ListRoleTags',
		'iam:TagRole',
		'iam:UntagRole',
		'iam:PassRole',
		'iam:PutRolePermissionsBoundary',
	],
	'AWS::Lambda::EventSourceMapping': [
		'lambda:CreateEventSourceMapping',
		'lambda:GetEventSourceMapping',
		'lambda:UpdateEventSourceMapping',
		'lambda:DeleteEventSourceMapping',
	],
	'AWS::Lambda::Function': [
		'lambda:CreateFunction',
		'lambda:GetFunction',
		'lambda:GetFunctionConfiguration',
		'lambda:GetFunctionCodeSigningConfig',
		'lambda:GetFunctionRecursionConfig',
		'lambda:GetFunctionScalingConfig',
		'lambda:GetRuntimeManagementConfig',
		'lambda:UpdateFunctionCode',
		'lambda:UpdateFunctionConfiguration',
		'lambda:PutFunctionRecursionConfig',
		'lambda:PutRuntimeManagementConfig',
		'lambda:DeleteFunction',
		'lambda:ListTags',
		'lambda:TagResource',
		'lambda:UntagResource',
		'lambda:GetLayerVersion',
	],
	'AWS::Lambda::Permission': ['lambda:AddPermission', 'lambda:RemovePermission', 'lambda:GetPolicy'],
	'AWS::Logs::LogGroup': [
		'logs:CreateLogGroup',
		'logs:DescribeLogGroups',
		'logs:PutRetentionPolicy',
		'logs:DeleteRetentionPolicy',
		'logs:DescribeIndexPolicies',
		'logs:DescribeResourcePolicies',
		'logs:GetDataProtectionPolicy',
		'logs:ListTagsForResource',
		'logs:TagResource',
		'logs:UntagResource',
		'logs:DeleteLogGroup',
	],
	'AWS::RDS::DBInstance': [
		'rds:CreateDBInstance',
		'rds:DescribeDBInstances',
		'rds:ModifyDBInstance',
		'rds:DeleteDBInstance',
		'rds:ListTagsForResource',
		'rds:AddTagsToResource',
		'rds:RemoveTagsFromResource',
	],
	'AWS::RDS::DBSubnetGroup': [
		'rds:CreateDBSubnetGroup',
		'rds:DescribeDBSubnetGroups',
		'rds:ModifyDBSubnetGroup',
		'rds:DeleteDBSubnetGroup',
		'rds:ListTagsForResource',
		'rds:AddTagsToResource',
		'rds:RemoveTagsFromResource',
	],
	'AWS::SQS::Queue': [
		'sqs:CreateQueue',
		'sqs:GetQueueAttributes',
		'sqs:GetQueueUrl',
		'sqs:SetQueueAttributes',
		'sqs:ListQueueTags',
		'sqs:TagQueue',
		'sqs:UntagQueue',
		'sqs:DeleteQueue',
	],
	'AWS::SQS::QueuePolicy': ['sqs:GetQueueAttributes', 'sqs:SetQueueAttributes'],
	'Custom::VpcRestrictDefaultSG': ['lambda:InvokeFunction'],
};

/**
 * Actions AWS authorizes against `Resource: '*'` rather than a resource ARN (#45 #8). Scoping any of these to an ARN
 * passes local checks and fails on real AWS.
 */
export const STAR_RESOURCE_ACTIONS: readonly string[] = [
	'lambda:CreateEventSourceMapping',
	'lambda:DeleteEventSourceMapping',
	'lambda:GetEventSourceMapping',
	'lambda:UpdateEventSourceMapping',
	'ec2:CreateTags',
	'ec2:DeleteTags',
];
