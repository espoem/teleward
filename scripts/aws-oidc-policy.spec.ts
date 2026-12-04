import { describe, expect, it } from 'vitest';
import { buildPlan, deployPolicy, teardownPolicy, trustPolicy, type Statement } from './aws-oidc-policy.ts';

const ACCOUNT = '111111111111';
const allowed = (statements: Statement[]) => statements.filter((statement) => statement.Effect === 'Allow');
const actionsOf = (statements: Statement[]) => allowed(statements).flatMap((statement) => statement.Action ?? []);

describe('trustPolicy', () => {
	it('names the repository and the one subject, and pins the audience', () => {
		const [statement] = trustPolicy(ACCOUNT, 'environment:production').Statement;
		expect(statement?.Action).toEqual(['sts:AssumeRoleWithWebIdentity']);
		expect(statement?.Condition).toEqual({
			StringEquals: {
				'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
				'token.actions.githubusercontent.com:sub': 'repo:espoem/teleward:environment:production',
			},
		});
		expect(JSON.stringify(statement?.Condition)).not.toContain('*');
		expect(JSON.stringify(statement?.Condition)).not.toContain('StringLike');
	});

	it.each([
		'',
		'environment:',
		'*',
		'environment:prod*',
		'ref:refs/heads/*',
		'ref:refs/heads/a b',
		'pull_request',
		'environment:production\n',
	])('refuses the subject %j', (subject) => expect(() => trustPolicy(ACCOUNT, subject)).toThrow('Unsupported subject'));

	it.each(['', '12345', '1111111111111', 'abcdefghijkl', '111111111111\n'])('refuses the account %j', (account) =>
		expect(() => trustPolicy(account, 'environment:production')).toThrow('12 digits'),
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

	it('allows nothing outside the one account and region, except the AWS-published layer and calls that take no resource', () => {
		for (const statement of allowed(statements)) {
			for (const resource of [statement.Resource].flat()) {
				if (resource === '*') continue;
				expect(resource).toMatch(
					new RegExp(
						`^arn:aws:[a-z0-9-]+:(eu-north-1)?:?${ACCOUNT}:|^arn:aws:iam::${ACCOUNT}:role/cdk-|^arn:aws:lambda:eu-north-1:615299751070:layer:AWSOpenTelemetryDistroJs$`,
					),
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

	it('grants no IAM write and no secret read', () => {
		for (const action of actionsOf(statements)) {
			expect(action).not.toMatch(/^iam:(Create|Put|Attach|Update|Delete)/);
			expect(action).not.toMatch(/^(secretsmanager|kms|ssm:(Get|Put|Delete))/);
		}
	});

	it('uses a Resource of * only for calls AWS cannot scope', () => {
		const wide = allowed(statements).filter((statement) => statement.Resource === '*');
		for (const statement of wide) {
			for (const action of statement.Action ?? [])
				expect(action).toMatch(/^(ecr:GetAuthorizationToken|[a-z0-9-]+:(Describe|List)[A-Za-z]*)$/);
		}
	});
});

describe('the deploy role', () => {
	const { Statement: statements } = deployPolicy(ACCOUNT);

	it('assumes only the CDK bootstrap roles of this account and region', () => {
		const assume = statements.find((statement) => statement.Sid === 'AssumeTheCdkBootstrapRoles');
		expect(assume?.Resource).toEqual([`arn:aws:iam::${ACCOUNT}:role/cdk-hnb659fds-*-role-${ACCOUNT}-eu-north-1`]);
	});

	it('cannot create or delete stacks, databases or networks itself', () => {
		for (const action of actionsOf(statements))
			expect(action).not.toMatch(/^(cloudformation:(Create|Delete|Update)|rds:|ec2:|ecs:|elasticloadbalancing:)/);
	});

	it('limits the Cognito smoke calls to pools tagged project=teleward', () => {
		const cognito = statements.find((statement) => statement.Sid === 'SmokeCognito');
		expect(cognito?.Condition).toEqual({ StringEquals: { 'aws:ResourceTag/project': 'teleward' } });
	});
});

describe('the teardown role', () => {
	const { Statement: statements } = teardownPolicy(ACCOUNT);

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
});

describe('buildPlan', () => {
	it('is the deploy role alone by default, trusting the production environment', () => {
		const plan = buildPlan(ACCOUNT, { teardownRole: false });
		expect(plan.roles.map((role) => role.name)).toEqual(['teleward-github-deploy']);
		expect(plan.provider.arn).toBe(`arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com`);
	});

	it('adds the teardown role only on request, trusting the main branch and never the deploy subject', () => {
		const plan = buildPlan(ACCOUNT, { teardownRole: true });
		expect(plan.roles.map((role) => role.subject)).toEqual(['environment:production', 'ref:refs/heads/main']);
	});
});
