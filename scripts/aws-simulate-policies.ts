// Proves what the IAM documents of scripts/aws-oidc-policy.ts allow and deny, with `aws iam simulate-custom-policy`
// (read-only: it evaluates the documents and creates nothing). Every case names the outcome it expects; the run exits 1
// on the first surprise.
//
//   AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-simulate-policies.ts
import { execFileSync } from 'node:child_process';
import {
	boundaryArn,
	boundaryPolicy,
	deployPolicy,
	executionPolicies,
	REGION,
	teardownPolicy,
	type PolicyDocument,
} from './aws-oidc-policy.ts';

type Outcome = 'allowed' | 'implicitDeny' | 'explicitDeny';
type Context = Record<string, string>;

export interface Case {
	name: string;
	policy: 'execution' | 'boundary' | 'deploy' | 'teardown';
	action: string;
	resource: string;
	context?: Context;
	expect: Outcome | 'denied';
}

export const cases = (account: string): Case[] => {
	const role = (name: string) => `arn:aws:iam::${account}:role/${name}`;
	const boundary = { 'iam:PermissionsBoundary': boundaryArn(account) };
	const region = { 'aws:RequestedRegion': REGION };
	const cdk = (kind: string, qualifier = 'tlward') => role(`cdk-${qualifier}-${kind}-role-${account}-${REGION}`);
	return [
		{
			name: 'read an event source mapping by its id alone',
			policy: 'execution',
			action: 'lambda:GetEventSourceMapping',
			resource: '*',
			context: region,
			expect: 'allowed',
		},
		{
			name: 'the teardown role deletes a network interface Lambda left behind',
			policy: 'teardown',
			action: 'ec2:DeleteNetworkInterface',
			resource: `arn:aws:ec2:${REGION}:${account}:network-interface/eni-0123456789abcdef0`,
			context: region,
			expect: 'allowed',
		},
		{
			name: 'the teardown role lists the network interfaces',
			policy: 'teardown',
			action: 'ec2:DescribeNetworkInterfaces',
			resource: '*',
			context: region,
			expect: 'allowed',
		},
		{
			name: 'delete an event source mapping by its id alone',
			policy: 'execution',
			action: 'lambda:DeleteEventSourceMapping',
			resource: '*',
			context: region,
			expect: 'allowed',
		},
		{
			name: 'map a queue to a teleward function against Resource: * (#45 #8)',
			policy: 'execution',
			action: 'lambda:CreateEventSourceMapping',
			resource: '*',
			context: { ...region, 'lambda:FunctionArn': `arn:aws:lambda:${REGION}:${account}:function:teleward-demo-x` },
			expect: 'allowed',
		},
		{
			name: 'update a teleward event source mapping against Resource: * (#45 #8)',
			policy: 'execution',
			action: 'lambda:UpdateEventSourceMapping',
			resource: '*',
			context: { ...region, 'lambda:FunctionArn': `arn:aws:lambda:${REGION}:${account}:function:teleward-demo-x` },
			expect: 'allowed',
		},
		{
			name: 'update a proxyloom event source mapping against Resource: * (#45 #8)',
			policy: 'execution',
			action: 'lambda:UpdateEventSourceMapping',
			resource: '*',
			context: { ...region, 'lambda:FunctionArn': `arn:aws:lambda:${REGION}:${account}:function:proxyloom-demo-x` },
			expect: 'denied',
		},
		{
			name: 'map a queue to a proxyloom function',
			policy: 'execution',
			action: 'lambda:CreateEventSourceMapping',
			resource: '*',
			context: { ...region, 'lambda:FunctionArn': `arn:aws:lambda:${REGION}:${account}:function:proxyloom-demo-x` },
			expect: 'denied',
		},
		{
			name: 'remove tags on a project=teleward resource during an update pass (#45 #6)',
			policy: 'execution',
			action: 'ec2:DeleteTags',
			resource: '*',
			context: { ...region, 'aws:ResourceTag/project': 'teleward' },
			expect: 'allowed',
		},
		{
			name: 'retag a project=teleward resource with a new expiry',
			policy: 'execution',
			action: 'ec2:CreateTags',
			resource: '*',
			context: {
				...region,
				'aws:ResourceTag/project': 'teleward',
				'aws:RequestTag/expires-at': '2026-12-11T10:00:00Z',
			},
			expect: 'allowed',
		},
		{
			name: 'move a project=teleward resource to another project',
			policy: 'execution',
			action: 'ec2:CreateTags',
			resource: '*',
			context: { ...region, 'aws:ResourceTag/project': 'teleward', 'aws:RequestTag/project': 'proxyloom' },
			expect: 'denied',
		},
		{
			name: 'retag a project=proxyloom resource',
			policy: 'execution',
			action: 'ec2:CreateTags',
			resource: '*',
			context: {
				...region,
				'aws:ResourceTag/project': 'proxyloom',
				'aws:RequestTag/expires-at': '2026-12-11T10:00:00Z',
			},
			expect: 'denied',
		},
		{
			name: 'create a teleward role with the boundary',
			policy: 'execution',
			action: 'iam:CreateRole',
			resource: role('teleward-x'),
			context: { ...region, ...boundary },
			expect: 'allowed',
		},
		{
			name: 'create a teleward role without the boundary',
			policy: 'execution',
			action: 'iam:CreateRole',
			resource: role('teleward-x'),
			context: region,
			expect: 'denied',
		},
		{
			name: 'create a teleward role with another boundary',
			policy: 'execution',
			action: 'iam:CreateRole',
			resource: role('teleward-x'),
			context: { ...region, 'iam:PermissionsBoundary': `arn:aws:iam::${account}:policy/other` },
			expect: 'denied',
		},
		{
			name: 'tag a teleward role (CDK tags every role it creates)',
			policy: 'execution',
			action: 'iam:TagRole',
			resource: role('teleward-x'),
			context: region,
			expect: 'allowed',
		},
		{
			name: 'tag the teardown role',
			policy: 'execution',
			action: 'iam:TagRole',
			resource: role('teleward-github-teardown'),
			context: region,
			expect: 'explicitDeny',
		},
		{
			name: 'delete a teleward role that carries the boundary',
			policy: 'execution',
			action: 'iam:DeleteRole',
			resource: role('teleward-x'),
			context: { ...region, ...boundary },
			expect: 'allowed',
		},
		{
			name: 'write an inline policy on a role with the boundary',
			policy: 'execution',
			action: 'iam:PutRolePolicy',
			resource: role('teleward-x'),
			context: { ...region, ...boundary },
			expect: 'allowed',
		},
		{
			name: 'write an inline policy on a role without it',
			policy: 'execution',
			action: 'iam:PutRolePolicy',
			resource: role('teleward-x'),
			context: region,
			expect: 'denied',
		},
		{
			name: 'create a role outside the teleward- prefix',
			policy: 'execution',
			action: 'iam:CreateRole',
			resource: role('proxyloom-x'),
			context: { ...region, ...boundary },
			expect: 'denied',
		},
		{
			name: 'create the deploy role again',
			policy: 'execution',
			action: 'iam:CreateRole',
			resource: role('teleward-github-deploy'),
			context: { ...region, ...boundary },
			expect: 'explicitDeny',
		},
		{
			name: 'rewrite the trust of the teardown role',
			policy: 'execution',
			action: 'iam:UpdateAssumeRolePolicy',
			resource: role('teleward-github-teardown'),
			context: { ...region, ...boundary },
			expect: 'explicitDeny',
		},
		{
			name: 'write a policy on a cdk bootstrap role',
			policy: 'execution',
			action: 'iam:PutRolePolicy',
			resource: cdk('cfn-exec'),
			context: { ...region, ...boundary },
			expect: 'denied',
		},
		{
			name: 'remove the boundary from a role',
			policy: 'execution',
			action: 'iam:DeleteRolePermissionsBoundary',
			resource: role('teleward-x'),
			context: region,
			expect: 'explicitDeny',
		},
		{
			name: 'swap the boundary for another',
			policy: 'execution',
			action: 'iam:PutRolePermissionsBoundary',
			resource: role('teleward-x'),
			context: { ...region, 'iam:PermissionsBoundary': `arn:aws:iam::${account}:policy/other` },
			expect: 'denied',
		},
		{
			name: 'add a version to the boundary policy',
			policy: 'execution',
			action: 'iam:CreatePolicyVersion',
			resource: boundaryArn(account),
			context: region,
			expect: 'explicitDeny',
		},
		{
			name: 'attach AdministratorAccess to a role',
			policy: 'execution',
			action: 'iam:AttachRolePolicy',
			resource: role('teleward-x'),
			context: { ...region, ...boundary, 'iam:PolicyARN': 'arn:aws:iam::aws:policy/AdministratorAccess' },
			expect: 'denied',
		},
		{
			name: 'attach the Lambda basic role to a role',
			policy: 'execution',
			action: 'iam:AttachRolePolicy',
			resource: role('teleward-x'),
			context: {
				...region,
				...boundary,
				'iam:PolicyARN': 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole',
			},
			expect: 'allowed',
		},
		{
			name: 'read the CDK bootstrap version (the template rule CloudFormation checks)',
			policy: 'execution',
			action: 'ssm:GetParameters',
			resource: `arn:aws:ssm:${REGION}:${account}:parameter/cdk-bootstrap/tlward/version`,
			context: region,
			expect: 'allowed',
		},
		{
			name: 'read the other project CDK bootstrap version',
			policy: 'execution',
			action: 'ssm:GetParameters',
			resource: `arn:aws:ssm:${REGION}:${account}:parameter/cdk-bootstrap/pxloom/version`,
			context: region,
			expect: 'denied',
		},
		{
			name: 'read a teleward repository policy (the ECR read handler does on every pass)',
			policy: 'execution',
			action: 'ecr:GetRepositoryPolicy',
			resource: `arn:aws:ecr:${REGION}:${account}:repository/teleward/api`,
			context: region,
			expect: 'allowed',
		},
		{
			name: 'set a repository policy outside teleward',
			policy: 'execution',
			action: 'ecr:SetRepositoryPolicy',
			resource: `arn:aws:ecr:${REGION}:${account}:repository/proxyloom/normalizer`,
			context: region,
			expect: 'denied',
		},
		{
			name: 'remove the tags of a project=proxyloom resource',
			policy: 'execution',
			action: 'ec2:DeleteTags',
			resource: '*',
			context: { ...region, 'aws:ResourceTag/project': 'proxyloom' },
			expect: 'denied',
		},
		{
			name: 'the teardown role lists the stacks',
			policy: 'teardown',
			action: 'cloudformation:ListStacks',
			resource: '*',
			context: region,
			expect: 'allowed',
		},
		{
			name: 'delete an untagged security group',
			policy: 'execution',
			action: 'ec2:DeleteSecurityGroup',
			resource: '*',
			context: region,
			expect: 'denied',
		},
		{
			name: 'delete a project=proxyloom security group',
			policy: 'execution',
			action: 'ec2:DeleteSecurityGroup',
			resource: '*',
			context: { ...region, 'aws:ResourceTag/project': 'proxyloom' },
			expect: 'denied',
		},
		{
			name: 'delete a project=teleward security group',
			policy: 'execution',
			action: 'ec2:DeleteSecurityGroup',
			resource: '*',
			context: { ...region, 'aws:ResourceTag/project': 'teleward' },
			expect: 'allowed',
		},
		{
			name: 'tag an existing foreign resource',
			policy: 'execution',
			action: 'ec2:CreateTags',
			resource: '*',
			context: region,
			expect: 'denied',
		},
		{
			name: 'tag a VPC while creating it',
			policy: 'execution',
			action: 'ec2:CreateTags',
			resource: '*',
			context: { ...region, 'ec2:CreateAction': 'CreateVpc' },
			expect: 'allowed',
		},
		{
			name: 'any call in another region',
			policy: 'execution',
			action: 'sqs:CreateQueue',
			resource: `arn:aws:sqs:eu-west-1:${account}:teleward-q`,
			context: { 'aws:RequestedRegion': 'eu-west-1' },
			expect: 'explicitDeny',
		},
		{
			name: 'a stack role creates a role',
			policy: 'boundary',
			action: 'iam:CreateRole',
			resource: role('teleward-y'),
			context: region,
			expect: 'denied',
		},
		{
			name: 'a stack role attaches a policy',
			policy: 'boundary',
			action: 'iam:AttachRolePolicy',
			resource: role('teleward-y'),
			context: region,
			expect: 'denied',
		},
		{
			name: 'a stack role assumes the deploy role',
			policy: 'boundary',
			action: 'sts:AssumeRole',
			resource: role('teleward-github-deploy'),
			context: region,
			expect: 'denied',
		},
		{
			name: 'a stack role passes the teardown role',
			policy: 'boundary',
			action: 'iam:PassRole',
			resource: role('teleward-github-teardown'),
			context: region,
			expect: 'explicitDeny',
		},
		{
			name: 'a stack role writes a log group',
			policy: 'boundary',
			action: 'logs:CreateLogGroup',
			resource: '*',
			context: region,
			expect: 'allowed',
		},
		{
			name: 'a stack role reads a secret parameter',
			policy: 'boundary',
			action: 'ssm:GetParameters',
			resource: '*',
			context: region,
			expect: 'allowed',
		},
		{
			name: 'a stack role reads Cognito users',
			policy: 'boundary',
			action: 'cognito-idp:ListUsers',
			resource: '*',
			context: region,
			expect: 'denied',
		},
		{
			name: 'the deploy role assumes the project deploy role',
			policy: 'deploy',
			action: 'sts:AssumeRole',
			resource: cdk('deploy'),
			context: region,
			expect: 'allowed',
		},
		{
			name: 'the deploy role assumes the project lookup role',
			policy: 'deploy',
			action: 'sts:AssumeRole',
			resource: cdk('lookup'),
			context: region,
			expect: 'denied',
		},
		{
			name: 'the deploy role assumes the project cfn-exec role',
			policy: 'deploy',
			action: 'sts:AssumeRole',
			resource: cdk('cfn-exec'),
			context: region,
			expect: 'denied',
		},
		{
			name: 'the deploy role assumes a default-qualifier deploy role',
			policy: 'deploy',
			action: 'sts:AssumeRole',
			resource: cdk('deploy', 'hnb659fds'),
			context: region,
			expect: 'denied',
		},
		{
			name: 'the teardown role deletes a project=proxyloom load balancer',
			policy: 'teardown',
			action: 'elasticloadbalancing:DeleteLoadBalancer',
			resource: `arn:aws:elasticloadbalancing:${REGION}:${account}:loadbalancer/app/x/1`,
			context: { ...region, 'aws:ResourceTag/project': 'proxyloom' },
			expect: 'denied',
		},
		{
			name: 'the teardown role deletes a project=teleward load balancer',
			policy: 'teardown',
			action: 'elasticloadbalancing:DeleteLoadBalancer',
			resource: `arn:aws:elasticloadbalancing:${REGION}:${account}:loadbalancer/app/x/1`,
			context: { ...region, 'aws:ResourceTag/project': 'teleward' },
			expect: 'allowed',
		},
		{
			name: 'the teardown role deletes a proxyloom stack',
			policy: 'teardown',
			action: 'cloudformation:DeleteStack',
			resource: `arn:aws:cloudformation:${REGION}:${account}:stack/proxyloom-demo/1`,
			context: region,
			expect: 'denied',
		},
	];
};

const documents = (account: string): Record<Case['policy'], PolicyDocument[]> => ({
	execution: executionPolicies(account).map((policy) => policy.document),
	boundary: [boundaryPolicy(account)],
	deploy: [deployPolicy(account)],
	teardown: [teardownPolicy(account)],
});

function decision(account: string, test: Case): string {
	const context = Object.entries(test.context ?? {}).map(
		([key, value]) => `ContextKeyName=${key},ContextKeyValues=${value},ContextKeyType=string`,
	);
	const out = execFileSync(
		'aws',
		[
			'iam',
			'simulate-custom-policy',
			'--policy-input-list',
			...documents(account)[test.policy].map((document) => JSON.stringify(document)),
			'--action-names',
			test.action,
			'--resource-arns',
			test.resource,
			...(context.length > 0 ? ['--context-entries', ...context] : []),
			'--query',
			'EvaluationResults[0].EvalDecision',
			'--output',
			'text',
		],
		{ encoding: 'utf8' },
	);
	return out.trim();
}

const matches = (expected: Case['expect'], actual: string) =>
	expected === 'denied' ? /Deny$/i.test(actual) : actual.toLowerCase() === expected.toLowerCase();

if (import.meta.main) {
	const account = execFileSync('aws', ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], {
		encoding: 'utf8',
	}).trim();
	let failed = 0;
	for (const test of cases(account)) {
		const actual = decision(account, test);
		const ok = matches(test.expect, actual);
		if (!ok) failed++;
		console.log(`${ok ? 'ok  ' : 'FAIL'} ${actual.padEnd(13)} (${test.expect}) ${test.policy}: ${test.name}`);
	}
	process.exitCode = failed === 0 ? 0 : 1;
}
