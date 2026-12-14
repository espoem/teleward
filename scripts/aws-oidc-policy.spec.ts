import { describe, expect, it } from 'vitest';
import {
	boundaryArn,
	boundaryPolicy,
	buildPlan,
	CDK_QUALIFIER,
	CFN_HANDLER_ACTIONS,
	deployPolicy,
	executionPolicies,
	STAR_RESOURCE_ACTIONS,
	teardownPolicy,
	trustPolicy,
	type Statement,
} from './aws-oidc-policy.ts';

const ACCOUNT = '111111111111';
const allowed = (statements: Statement[]) => statements.filter((statement) => statement.Effect === 'Allow');
const actionsOf = (statements: Statement[]) => allowed(statements).flatMap((statement) => statement.Action ?? []);
const PROVIDER = `arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com`;

describe('trustPolicy', () => {
	const [statement] = trustPolicy(ACCOUNT, 'environment:production', 'deploy.yml').Statement;

	it('names the repository and the one subject, and pins the audience', () => {
		expect(statement?.Action).toEqual(['sts:AssumeRoleWithWebIdentity']);
		expect(statement?.Condition).toEqual({
			StringEquals: {
				'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
				'token.actions.githubusercontent.com:sub': 'repo:espoem@16621517/teleward@1475822009:environment:production',
				'token.actions.githubusercontent.com:ref': 'refs/heads/main',
				// A branch that declares the environment, or another workflow on main, is refused by AWS itself.
				'token.actions.githubusercontent.com:job_workflow_ref':
					'espoem/teleward/.github/workflows/deploy.yml@refs/heads/main',
			},
		});
		expect(JSON.stringify(statement?.Condition)).not.toContain('*');
		expect(JSON.stringify(statement?.Condition)).not.toContain('StringLike');
	});

	// IAM rejects a trust statement without a principal, and one with a resource (MalformedPolicyDocument).
	it('has the OIDC provider as its principal and no Resource, NotPrincipal or NotAction', () => {
		expect(statement?.Principal).toEqual({ Federated: PROVIDER });
		for (const key of ['Resource', 'NotResource', 'NotPrincipal', 'NotAction'])
			expect(statement).not.toHaveProperty(key);
	});

	it.each([
		'',
		'environment:',
		'*',
		'environment:prod*',
		'ref:refs/heads/main',
		'ref:refs/heads/*',
		'pull_request',
		'environment:production\n',
		'environment:Production',
	])('refuses the subject %j', (subject) =>
		expect(() => trustPolicy(ACCOUNT, subject, 'deploy.yml')).toThrow('Unsupported subject'),
	);

	it.each(['', '*.yml', 'deploy', '../deploy.yml', 'deploy.yml\n', 'Deploy.yml'])(
		'refuses the workflow file %j',
		(workflow) =>
			expect(() => trustPolicy(ACCOUNT, 'environment:production', workflow)).toThrow('Unsupported workflow'),
	);

	it.each(['', '12345', '1111111111111', 'abcdefghijkl', '111111111111\n'])('refuses the account %j', (account) =>
		expect(() => trustPolicy(account, 'environment:production', 'deploy.yml')).toThrow('12 digits'),
	);
});

describe.each([
	['deploy', deployPolicy],
	['teardown', teardownPolicy],
])('the %s policy', (_name, policy) => {
	const { Statement: statements } = policy(ACCOUNT);

	it('has no wildcard action, and no service-wide wildcard', () => {
		for (const action of actionsOf(statements)) {
			expect(action).not.toBe('*');
			expect(action).not.toMatch(/:\*$/);
		}
	});

	it('allows nothing outside the one account and region, except calls that take no resource', () => {
		for (const statement of allowed(statements)) {
			for (const resource of [statement.Resource].flat()) {
				if (resource === '*') continue;
				expect(resource).toMatch(
					new RegExp(`^arn:aws:[a-z0-9-]+:(eu-north-1)?:?${ACCOUNT}:|^arn:aws:iam::${ACCOUNT}:role/cdk-`),
				);
			}
		}
	});

	it('denies every region but eu-north-1', () => {
		const lock = statements.find((statement) => statement.Sid === 'OnlyEuNorth1');
		expect(lock).toMatchObject({
			Effect: 'Deny',
			Condition: { StringNotEquals: { 'aws:RequestedRegion': 'eu-north-1' } },
		});
	});

	it('grants no IAM write, no secret read and no layer listing', () => {
		for (const action of actionsOf(statements)) {
			expect(action).not.toMatch(/^iam:(Create|Put|Attach|Update|Delete)/);
			expect(action).not.toMatch(/^(secretsmanager|kms|ssm:(Get|Put|Delete))/);
			expect(action).not.toBe('lambda:ListLayerVersions');
		}
	});

	it('uses a Resource of * only for calls AWS cannot scope', () => {
		const wide = allowed(statements).filter((statement) => statement.Resource === '*');
		for (const statement of wide) {
			for (const action of statement.Action ?? [])
				expect(action).toMatch(/^(ecr:GetAuthorizationToken|tag:GetResources|[a-z0-9-]+:(Describe|List)[A-Za-z]*)$/);
		}
	});
});

describe('the deploy role', () => {
	const { Statement: statements } = deployPolicy(ACCOUNT);

	it('assumes only the deploy and the two publishing roles of the project qualifier, never the execution or the lookup role', () => {
		const assume = statements.find((statement) => statement.Sid === 'AssumeTheCdkBootstrapRoles');
		expect(assume?.Resource).toEqual(
			['deploy', 'file-publishing', 'image-publishing'].map(
				(kind) => `arn:aws:iam::${ACCOUNT}:role/cdk-tlward-${kind}-role-${ACCOUNT}-eu-north-1`,
			),
		);
		expect(CDK_QUALIFIER).toBe('tlward');
		expect(JSON.stringify(assume)).not.toMatch(/cfn-exec|lookup|hnb659fds/);
	});

	it('cannot create or delete stacks, databases or networks itself', () => {
		for (const action of actionsOf(statements))
			expect(action).not.toMatch(/^(cloudformation:(Create|Delete|Update)|rds:|ec2:|ecs:|elasticloadbalancing:)/);
	});

	it('reads the notifier log group of the stack for the alert-pipeline smoke, and nothing else of CloudWatch Logs', () => {
		const logs = statements.filter((statement) => statement.Action?.some((action) => action.startsWith('logs:')));
		expect(logs).toHaveLength(1);
		expect(logs[0]?.Action).toEqual(['logs:FilterLogEvents']);
		expect(logs[0]?.Resource).toEqual([`arn:aws:logs:eu-north-1:${ACCOUNT}:log-group:/teleward/*`]);
	});
});

describe('the teardown role deletions', () => {
	it('can delete every kind of Express leftover the script deletes', () => {
		const actions = actionsOf(teardownPolicy(ACCOUNT).Statement);
		expect(actions).toEqual(
			expect.arrayContaining([
				'acm:DeleteCertificate',
				'cloudwatch:DeleteAlarms',
				'ec2:DeleteSecurityGroup',
				'elasticloadbalancing:DeleteLoadBalancer',
				'elasticloadbalancing:DeleteRule',
				'elasticloadbalancing:DeleteTargetGroup',
				'logs:DeleteLogGroup',
				'cloudformation:DeleteStack',
			]),
		);
	});
});

describe('the teardown role discovery', () => {
	it('may find tagged resources and list the stack resources it must not sweep', () => {
		const actions = actionsOf(teardownPolicy(ACCOUNT).Statement);
		expect(actions).toEqual(expect.arrayContaining(['tag:GetResources', 'cloudformation:ListStackResources']));
	});
});

describe('the teardown role', () => {
	const { Statement: statements } = teardownPolicy(ACCOUNT);
	const byTag = { StringEquals: { 'aws:ResourceTag/project': 'teleward' } };

	it('deletes stacks only by the teleward- prefix', () => {
		const stacks = statements.find((statement) => statement.Sid === 'StacksOfTheProject');
		expect(stacks?.Resource).toEqual([`arn:aws:cloudformation:eu-north-1:${ACCOUNT}:stack/teleward-*/*`]);
	});

	it('snapshots only teleward databases', () => {
		const snapshot = statements.find((statement) => statement.Sid === 'SnapshotTheDatabase');
		for (const resource of [snapshot?.Resource].flat()) expect(resource).toContain(':teleward-*');
	});

	it('passes only the CDK execution role, and only to CloudFormation', () => {
		const pass = statements.find((statement) => statement.Sid === 'PassTheCdkExecutionRole');
		expect(pass?.Condition).toEqual({ StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } });
	});

	it('cannot deploy: no create or update action anywhere', () => {
		for (const action of actionsOf(statements)) expect(action).not.toMatch(/:(Create(?!DBSnapshot)|Update|Put|Run)/);
	});

	// Proxyloom's Express load balancer, target groups and security groups live in the same account and region.
	it('deletes a load balancer, rule, target group, security group, alarm or certificate only when it is tagged project=teleward', () => {
		const deletes = statements.filter((statement) =>
			statement.Action?.some(
				(action) =>
					/^(elasticloadbalancing|ec2|acm|cloudwatch):Delete/.test(action) && action !== 'ec2:DeleteNetworkInterface',
			),
		);
		expect(deletes).toHaveLength(1);
		expect(deletes[0]?.Condition).toEqual(byTag);
	});

	it('deletes network interfaces of this account and region alone, which carry no tag to scope them by', () => {
		const interfaces = statements.filter((statement) => statement.Action?.includes('ec2:DeleteNetworkInterface'));
		expect(interfaces).toHaveLength(1);
		expect(interfaces[0]?.Action).toEqual(['ec2:DeleteNetworkInterface']);
		expect(interfaces[0]?.Resource).toEqual([`arn:aws:ec2:eu-north-1:${ACCOUNT}:network-interface/*`]);
	});

	it('deletes log groups only under /teleward/, /aws/lambda/teleward- or a tagged /aws/ecs/teleward-', () => {
		const logs = statements.filter((statement) => statement.Action?.includes('logs:DeleteLogGroup'));
		const resources = logs.flatMap((statement) => [statement.Resource].flat());
		expect(resources.toSorted()).toEqual(
			[
				`arn:aws:logs:eu-north-1:${ACCOUNT}:log-group:/aws/ecs/teleward-*`,
				`arn:aws:logs:eu-north-1:${ACCOUNT}:log-group:/aws/lambda/teleward-*`,
				`arn:aws:logs:eu-north-1:${ACCOUNT}:log-group:/teleward/*`,
			].toSorted(),
		);
		const ecs = logs.find((statement) => [statement.Resource].flat().some((r) => r.includes('/aws/ecs/')));
		expect(ecs?.Condition).toEqual(byTag);
		expect(JSON.stringify(statements)).not.toContain('/aws/ecs/*');
	});
});

describe('the CDK execution policies', () => {
	const policies = executionPolicies(ACCOUNT);
	const statements = policies.flatMap((policy) => policy.document.Statement);

	it('fit the 6,144 character limit of a managed policy, each', () => {
		for (const policy of policies) expect(JSON.stringify(policy.document).replace(/\s/g, '').length).toBeLessThan(6144);
	});

	it('are not an administrator: no action wildcard, a region lock, no other account', () => {
		for (const action of actionsOf(statements)) expect(action).not.toMatch(/\*/);
		for (const policy of policies) expect(policy.document.Statement[0]?.Sid).toBe('OnlyEuNorth1');
	});

	it('create roles only named teleward-*, attach only the listed AWS managed policies, and pass roles only to their services', () => {
		for (const statement of allowed(statements).filter((s) =>
			s.Action?.some((a) => /^iam:(Create|Put|Attach|PassRole)/.test(a)),
		)) {
			if (statement.Sid === 'ServiceLinkedRoles') continue;
			expect([statement.Resource].flat()).toEqual([`arn:aws:iam::${ACCOUNT}:role/teleward-*`]);
		}
		const attach = statements.find((statement) => statement.Sid === 'AttachTheManagedPoliciesTheStacksUse');
		for (const policy of attach?.Condition?.['ArnEquals']?.['iam:PolicyARN'] ?? [])
			expect(policy).toMatch(/^arn:aws:iam::aws:policy\//);
		expect(JSON.stringify(statements)).not.toContain('AdministratorAccess');
		const pass = statements.find((statement) => statement.Sid === 'PassRolesToTheirServices');
		expect(pass?.Condition?.['StringEquals']?.['iam:PassedToService']).toEqual([
			'ecs.amazonaws.com',
			'ecs-tasks.amazonaws.com',
			'lambda.amazonaws.com',
		]);
	});

	// Without the boundary an inline `Action: *` policy on a `teleward-x` role is an administrator (review F1).
	// IAM offers the key `iam:PermissionsBoundary` on these role actions only (service authorization reference for IAM,
	// read 2026-12-04). On any other action the key is absent from the request, so a condition on it denies the call.
	const BOUNDARY_KEY_ACTIONS = [
		'iam:AttachRolePolicy',
		'iam:CreateRole',
		'iam:DeleteRole',
		'iam:DeleteRolePermissionsBoundary',
		'iam:DeleteRolePolicy',
		'iam:DetachRolePolicy',
		'iam:PutRolePermissionsBoundary',
		'iam:PutRolePolicy',
		'iam:UpdateAssumeRolePolicy',
		'iam:UpdateRole',
		'iam:UpdateRoleDescription',
	];

	it('puts the boundary condition only on actions that carry the key, and leaves tagging unconditioned', () => {
		for (const statement of allowed(statements).filter(
			(s) => s.Condition?.['StringEquals']?.['iam:PermissionsBoundary'],
		))
			for (const action of statement.Action ?? []) expect(BOUNDARY_KEY_ACTIONS).toContain(action);
		const tags = statements.find((s) => s.Sid === 'TagRoles');
		expect(tags?.Action).toEqual(['iam:TagRole', 'iam:UntagRole']);
		expect(tags?.Condition).toBeUndefined();
		expect(tags?.Resource).toBe(`arn:aws:iam::${ACCOUNT}:role/teleward-*`);
	});

	it('allow every IAM role write only while the role carries the permissions boundary', () => {
		const writes = /^iam:(Create|Delete|Put|Attach|Detach|Update)/;
		const writers = allowed(statements).filter((s) =>
			s.Action?.some((a) => writes.test(a) && !/ServiceLinked/.test(a)),
		);
		expect(writers.length).toBeGreaterThan(0);
		for (const statement of writers)
			expect(statement.Condition?.['StringEquals']?.['iam:PermissionsBoundary']).toBe(boundaryArn(ACCOUNT));
		const created = writers.flatMap((s) => s.Action ?? []);
		expect(created).toEqual(
			expect.arrayContaining(['iam:CreateRole', 'iam:PutRolePolicy', 'iam:PutRolePermissionsBoundary']),
		);
	});

	it('deny removing the boundary, any write on the bootstrap roles, and any write on a managed policy', () => {
		const denies = statements.filter((s) => s.Effect === 'Deny' && s.Sid !== 'OnlyEuNorth1');
		expect(denies.flatMap((s) => s.Action ?? [])).toEqual(
			expect.arrayContaining([
				'iam:DeleteRolePermissionsBoundary',
				'iam:CreatePolicyVersion',
				'iam:SetDefaultPolicyVersion',
			]),
		);
		const bootstrap = denies.find((s) => s.Sid === 'NoWritesOnTheBootstrapRoles');
		expect(bootstrap?.Resource).toEqual([
			`arn:aws:iam::${ACCOUNT}:role/teleward-github-deploy`,
			`arn:aws:iam::${ACCOUNT}:role/teleward-github-teardown`,
			`arn:aws:iam::${ACCOUNT}:role/cdk-${CDK_QUALIFIER}-*`,
		]);
	});

	it('write EC2 tags while creating or on project=teleward resources, and delete network resources only when so tagged', () => {
		const tags = statements.find((s) => s.Sid === 'TagWhileCreating');
		expect(tags?.Condition?.['StringEquals']?.['ec2:CreateAction']).toBeDefined();
		const retag = statements.find((s) => s.Sid === 'RetagTheProject');
		expect(retag?.Condition).toEqual({
			StringEquals: { 'aws:ResourceTag/project': 'teleward' },
			StringEqualsIfExists: { 'aws:RequestTag/project': 'teleward' },
		});
		const others = statements.filter((s) => s.Sid !== 'TagWhileCreating' && s.Sid !== 'RetagTheProject');
		expect(actionsOf(others)).not.toContain('ec2:CreateTags');
		const deletes = statements.find((s) => s.Sid === 'NetworkDeletesOfTheProject');
		expect(deletes?.Condition).toEqual({ StringEquals: { 'aws:ResourceTag/project': 'teleward' } });
		expect(deletes?.Action).toEqual(expect.arrayContaining(['ec2:DeleteSecurityGroup', 'ec2:DeleteVpc']));
	});

	it('reads the ADOT layer by version and the database password parameter only under /teleward/', () => {
		const layer = statements.find((statement) => statement.Sid === 'ReadTheAdotLayer');
		expect(layer?.Resource).toBe('arn:aws:lambda:eu-north-1:615299751070:layer:AWSOpenTelemetryDistroJs:*');
		const ssm = statements.find((statement) => statement.Sid === 'ReadTheDatabasePassword');
		expect(ssm?.Resource).toBe(`arn:aws:ssm:eu-north-1:${ACCOUNT}:parameter/teleward/*`);
	});
});

describe('buildPlan', () => {
	it('is the deploy role alone when asked, trusting the production environment', () => {
		const plan = buildPlan(ACCOUNT, { teardownRole: false });
		expect(plan.roles.map((role) => role.name)).toEqual(['teleward-github-deploy']);
		expect(plan.provider.arn).toBe(PROVIDER);
		expect(plan.boundary.arn).toBe(`arn:aws:iam::${ACCOUNT}:policy/teleward-boundary`);
	});

	it('adds the teardown role only on request, trusting its own environment and never the deploy subject', () => {
		const plan = buildPlan(ACCOUNT, { teardownRole: true });
		expect(plan.roles.map((role) => role.subject)).toEqual([
			'environment:production',
			'environment:production-teardown',
		]);
		for (const role of plan.roles) expect(role.trust.Statement[0]?.Principal).toEqual({ Federated: PROVIDER });
	});

	it('lists the execution policies with the ARNs the cdk bootstrap command names', () => {
		const plan = buildPlan(ACCOUNT, { teardownRole: false });
		expect(plan.executionPolicies.map((policy) => policy.arn)).toEqual([
			`arn:aws:iam::${ACCOUNT}:policy/teleward-cdk-execution-infrastructure`,
			`arn:aws:iam::${ACCOUNT}:policy/teleward-cdk-execution-services`,
		]);
	});
});

describe('the permissions boundary', () => {
	const { Statement: statements } = boundaryPolicy(ACCOUNT);

	it('grants no IAM write, only passing a teleward role and service-linked roles', () => {
		const iam = actionsOf(statements).filter((action) => action.startsWith('iam:'));
		expect(iam.toSorted()).toEqual(['iam:CreateServiceLinkedRole', 'iam:GetRole', 'iam:PassRole']);
		expect(actionsOf(statements)).not.toContain('sts:AssumeRole');
	});

	it('never lets a stack role pass or assume the bootstrap roles', () => {
		const deny = statements.find((s) => s.Sid === 'NeverTheBootstrapRoles');
		expect(deny?.Effect).toBe('Deny');
		expect(deny?.Action).toEqual(['iam:PassRole', 'sts:AssumeRole']);
	});

	it('fits a managed policy and is created by the plan, before the execution policies', () => {
		expect(JSON.stringify(boundaryPolicy(ACCOUNT)).length).toBeLessThan(6144);
		expect(buildPlan(ACCOUNT, { teardownRole: true }).boundary.document).toEqual(boundaryPolicy(ACCOUNT));
	});
});

describe('AWS deploy invariants (#45)', () => {
	const statements = executionPolicies(ACCOUNT).flatMap((policy) => policy.document.Statement);
	const allowStatements = allowed(statements);
	const granted = new Set(actionsOf(statements));

	it('grants every CloudFormation create/read/update/delete handler action required by synthesized resource types', () => {
		const missing: string[] = [];
		for (const [resourceType, actions] of Object.entries(CFN_HANDLER_ACTIONS)) {
			for (const action of actions) {
				if (!granted.has(action)) missing.push(`${resourceType}: ${action}`);
			}
		}
		expect(missing).toEqual([]);
	});

	it('grants ssm:GetParameters on the project CDK bootstrap version parameter (#45 #1)', () => {
		const bootstrapParam = allowStatements.find(
			(s) =>
				s.Action?.includes('ssm:GetParameters') &&
				[s.Resource]
					.flat()
					.includes(`arn:aws:ssm:eu-north-1:${ACCOUNT}:parameter/cdk-bootstrap/${CDK_QUALIFIER}/version`),
		);
		expect(bootstrapParam).toBeDefined();
	});

	it('authorizes *-resource actions against Resource: "*" rather than a resource ARN (#45 #8)', () => {
		for (const action of STAR_RESOURCE_ACTIONS) {
			const matching = allowStatements.filter((s) => s.Action?.includes(action));
			expect(matching.length, `expected at least one Allow statement for ${action}`).toBeGreaterThan(0);
			expect(
				matching.every((s) => s.Resource === '*'),
				`${action} must use Resource: '*' (AWS ignores resource ARNs for it)`,
			).toBe(true);
		}
		const esm = allowStatements.find((s) => s.Sid === 'EventSourceMappings');
		expect(esm?.Condition).toEqual({
			ArnLikeIfExists: { 'lambda:FunctionArn': `arn:aws:lambda:eu-north-1:${ACCOUNT}:function:teleward-*` },
		});
	});
});
