import { describe, expect, it } from 'vitest';
import {
	classifyAwsError,
	deletionOrder,
	expiredStacks,
	expiresAtOf,
	managedArnsFromOutputs,
	managedFromTagged,
	orphanStages,
	HARD_MAX_AGE_HOURS,
	planLeftovers,
	snapshotIdentifier,
	type ManagedArns,
	type StackSummary,
} from './aws-teardown-core.ts';

const NOW = new Date('2026-12-04T13:00:00Z');
const stack = (name: string, tags: Record<string, string>, status = 'CREATE_COMPLETE'): StackSummary => ({
	name,
	status,
	tags,
	outputs: {},
});
const created = (name: string, tags: Record<string, string>, status: string, createdAt: string): StackSummary => ({
	...stack(name, tags, status),
	createdAt: new Date(createdAt),
});
const mine = (expires: string) => ({ project: 'teleward', 'expires-at': expires });

describe('expiredStacks', () => {
	it('selects stacks whose expires-at is not after now, including exactly now', () => {
		const result = expiredStacks(
			[
				stack('teleward-old', mine('2026-12-04T12:59:59Z')),
				stack('teleward-now', mine('2026-12-04T13:00:00Z')),
				stack('teleward-later', mine('2026-12-04T13:00:01Z')),
			],
			NOW,
		);
		expect(result.map((s) => s.name)).toEqual(['teleward-old', 'teleward-now']);
	});

	it.each([
		['no tag', {}],
		['an empty tag', mine('')],
		['a date without a time', mine('2026-12-03')],
		['an offset instead of Z', mine('2026-12-03T10:00:00+01:00')],
		['milliseconds', mine('2026-12-03T10:00:00.000Z')],
		['text', mine('tomorrow')],
		['an impossible date', mine('2026-13-45T99:99:99Z')],
	])('never expires a stack with %s', (_n, tags) => {
		expect(expiredStacks([stack('teleward-x', tags)], NOW)).toEqual([]);
	});

	it('ignores stacks of another project or with a name outside the teleward pattern', () => {
		expect(expiredStacks([stack('teleward-x', { ...mine('2020-01-01T00:00:00Z'), project: 'other' })], NOW)).toEqual(
			[],
		);
		for (const name of [
			'other-x',
			'teleward',
			'Teleward-x',
			'teleward-x;rm',
			'teleward-' + 'a'.repeat(13),
			'teleward-x-registry-y',
		]) {
			expect(expiredStacks([stack(name, mine('2020-01-01T00:00:00Z'))], NOW)).toEqual([]);
		}
	});

	it('leaves stacks that are already deleting or deleted', () => {
		expect(expiredStacks([stack('teleward-x', mine('2020-01-01T00:00:00Z'), 'DELETE_IN_PROGRESS')], NOW)).toEqual([]);
		expect(expiredStacks([stack('teleward-x', mine('2020-01-01T00:00:00Z'), 'DELETE_COMPLETE')], NOW)).toEqual([]);
		expect(expiredStacks([stack('teleward-x', mine('2020-01-01T00:00:00Z'), 'DELETE_FAILED')], NOW)).toHaveLength(1);
	});
});

describe('expiresAtOf', () => {
	it('reads the ExpiresAt output first, the tag of an older stack second', () => {
		const tagged = { tags: mine('2026-12-04T13:00:00Z'), outputs: { ExpiresAt: '2026-12-04T15:00:00Z' } };
		expect(expiresAtOf(tagged)?.toISOString()).toBe('2026-12-04T15:00:00.000Z');
		expect(
			expiresAtOf({ tags: { project: 'teleward' }, outputs: { ExpiresAt: '2026-12-04T15:00:00Z' } })?.toISOString(),
		).toBe('2026-12-04T15:00:00.000Z');
	});

	it('parses the one accepted format', () =>
		expect(expiresAtOf({ tags: mine('2026-12-04T13:00:00Z') })?.toISOString()).toBe('2026-12-04T13:00:00.000Z'));
});

describe('deletionOrder and snapshotIdentifier', () => {
	it('puts the registry stack after the application stack', () => {
		const names = deletionOrder([
			stack('teleward-demo-registry', {}),
			stack('teleward-b', {}),
			stack('teleward-demo', {}),
		]).map((s) => s.name);
		expect(names).toEqual(['teleward-b', 'teleward-demo', 'teleward-demo-registry']);
	});

	it('names the snapshot after the stack and its expiry, so one deployment has one snapshot', () => {
		expect(
			snapshotIdentifier(
				{ name: 'teleward-demo', tags: mine('2026-12-04T13:00:00Z') },
				new Date('2026-01-01T00:00:00Z'),
			),
		).toBe('teleward-demo-20261204T130000Z');
		expect(snapshotIdentifier({ name: 'teleward-demo', tags: {} }, new Date('2026-01-01T00:00:00.123Z'))).toBe(
			'teleward-demo-20260101T000000Z',
		);
	});

	it('produces an identifier RDS accepts (letters, digits, hyphens, at most 255, no double hyphen)', () => {
		const id = snapshotIdentifier({ name: 'teleward-demo', tags: mine('2026-12-04T13:00:00Z') }, NOW);
		expect(id).toMatch(/^[A-Za-z][A-Za-z0-9-]{0,254}$/);
		expect(id).not.toMatch(/--/);
	});
});

const arn = (service: string, resource: string) => `arn:aws:${service}:eu-north-1:111111111111:${resource}`;
const LB = arn('elasticloadbalancing', 'loadbalancer/app/x/1');

describe('managedArnsFromOutputs', () => {
	it('splits, de-duplicates and keeps only well-formed eu-north-1 ARNs', () => {
		const result = managedArnsFromOutputs({
			ManagedLoadBalancerArns: `${LB},${LB},,arn:aws:elasticloadbalancing:us-east-1:111111111111:loadbalancer/app/y/2,not-an-arn`,
			ManagedLogGroupArns: arn('logs', 'log-group:/aws/ecs/x:*'),
		});
		expect(result.loadBalancers).toEqual([LB]);
		expect(result.logGroups).toEqual([arn('logs', 'log-group:/aws/ecs/x:*')]);
		expect(result.targetGroups).toEqual([]);
	});

	it('drops an ARN carrying shell or whitespace characters', () => {
		const result = managedArnsFromOutputs({
			ManagedTargetGroupArns: [
				arn('elasticloadbalancing', 'targetgroup/a b/1'),
				arn('elasticloadbalancing', 'targetgroup/a;b/1'),
				arn('elasticloadbalancing', 'targetgroup/ok/1'),
			].join(','),
		});
		expect(result.targetGroups).toEqual([arn('elasticloadbalancing', 'targetgroup/ok/1')]);
	});
});

describe('planLeftovers', () => {
	const recorded: ManagedArns = {
		loadBalancers: [LB],
		listenerRules: [arn('elasticloadbalancing', 'listener-rule/app/x/1/a/r1')],
		targetGroups: [arn('elasticloadbalancing', 'targetgroup/t/1')],
		securityGroups: [arn('ec2', 'security-group/sg-1')],
		logGroups: [arn('logs', 'log-group:/g:*')],
		certificates: [arn('acm', 'certificate/c1')],
		alarms: [arn('cloudwatch', 'alarm:a1')],
	};
	const all = new Set(Object.values(recorded).flat());

	it('orders rules, target groups, balancer, security groups, log groups, alarms, certificates', () => {
		const plan = planLeftovers(recorded, all, new Map([[LB, recorded.listenerRules]]));
		expect(plan.actions.map((a) => a.kind)).toEqual([
			'listener-rule',
			'target-group',
			'load-balancer',
			'security-group',
			'log-group',
			'metric-alarm',
			'certificate',
		]);
		expect(plan.skipped).toEqual([]);
	});

	it('plans nothing for what is already gone', () => {
		expect(planLeftovers(recorded, new Set(), new Map()).actions).toEqual([]);
	});

	it('keeps a balancer with a foreign rule, and the security groups with it', () => {
		const plan = planLeftovers(
			recorded,
			all,
			new Map([[LB, [...recorded.listenerRules, arn('elasticloadbalancing', 'listener-rule/app/x/1/a/other')]]]),
		);
		expect(plan.actions.map((a) => a.kind)).toEqual([
			'listener-rule',
			'target-group',
			'log-group',
			'metric-alarm',
			'certificate',
		]);
		expect(plan.skipped).toHaveLength(2);
	});
});

describe('classifyAwsError', () => {
	it.each([
		['LoadBalancerNotFoundException', 'done'],
		['DBSnapshotNotFound', 'done'],
		['ResourceInUseException', 'retry'],
		['DependencyViolation', 'retry'],
		['ThrottlingException', 'retry'],
		['AccessDenied', 'fail'],
		['ValidationError', 'fail'],
	])('%s is %s', (name, verdict) => expect(classifyAwsError(name)).toBe(verdict));
});

// Review F7: the teardown must never delete a stack a deploy is still working on, and must always end a stuck one.
describe('expiredStacks and the deploy', () => {
	const expired = mine('2026-12-04T12:00:00Z');

	it.each(['CREATE_IN_PROGRESS', 'UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 'ROLLBACK_IN_PROGRESS'])(
		'leaves an expired stack in %s to the deploy',
		(status) => expect(expiredStacks([stack('teleward-demo', expired, status)], NOW)).toEqual([]),
	);

	it('takes a stack in a settled state, including a failed create or update', () => {
		const names = [
			'CREATE_COMPLETE',
			'UPDATE_COMPLETE',
			'CREATE_FAILED',
			'ROLLBACK_COMPLETE',
			'UPDATE_ROLLBACK_COMPLETE',
		];
		for (const status of names) expect(expiredStacks([stack('teleward-demo', expired, status)], NOW)).toHaveLength(1);
	});

	it('retries DELETE_FAILED on every run, even before the expiry', () => {
		const result = expiredStacks([stack('teleward-demo', mine('2099-01-01T00:00:00Z'), 'DELETE_FAILED')], NOW);
		expect(result).toHaveLength(1);
	});

	it('ignores DELETE_FAILED of a stack that is not tagged project=teleward', () => {
		expect(expiredStacks([stack('proxyloom-demo', { project: 'proxyloom' }, 'DELETE_FAILED')], NOW)).toEqual([]);
		expect(expiredStacks([stack('teleward-demo', {}, 'DELETE_FAILED')], NOW)).toEqual([]);
	});

	it(`takes a stack older than ${HARD_MAX_AGE_HOURS} hours whatever its tag says, but not a younger one`, () => {
		const old = created('teleward-demo', mine('2099-01-01T00:00:00Z'), 'UPDATE_COMPLETE', '2026-12-04T04:59:59Z');
		const young = created('teleward-demo', mine('2099-01-01T00:00:00Z'), 'UPDATE_COMPLETE', '2026-12-04T05:00:01Z');
		expect(expiredStacks([old], NOW)).toHaveLength(1);
		expect(expiredStacks([young], NOW)).toEqual([]);
		expect(expiredStacks([created('teleward-demo', {}, 'UPDATE_COMPLETE', '2026-12-04T00:00:00Z')], NOW)).toEqual([]);
	});

	it('takes an in-progress stack only once it is past the age backstop (stuck)', () => {
		const stuck = created('teleward-demo', expired, 'CREATE_IN_PROGRESS', '2026-12-03T12:00:00Z');
		expect(expiredStacks([stuck], NOW)).toHaveLength(1);
	});
});

describe('Express resources found by tag', () => {
	const lb =
		'arn:aws:elasticloadbalancing:eu-north-1:111111111111:loadbalancer/app/ecs-express-gateway-alb-1a2b3c4d/50dc6c495c0c9188';
	const sg = 'arn:aws:ec2:eu-north-1:111111111111:security-group/sg-0aaa1111';
	const ours = { project: 'teleward', stage: 'demo' };

	it('sorts the ARNs of one stage into the kinds the sweep deletes, in no particular order of discovery', () => {
		const found = managedFromTagged(
			[
				{ arn: sg, tags: ours },
				{ arn: lb, tags: ours },
				{ arn: 'arn:aws:acm:eu-north-1:111111111111:certificate/9f1c0d2e-0000-4000-8000-000000000001', tags: ours },
				{ arn: 'arn:aws:cloudwatch:eu-north-1:111111111111:alarm:TargetTracking-high', tags: ours },
			],
			'demo',
			new Set(),
		);
		expect(found.loadBalancers).toEqual([lb]);
		expect(found.securityGroups).toEqual([sg]);
		expect(found.certificates).toHaveLength(1);
		expect(found.alarms).toHaveLength(1);
	});

	it.each([
		['another stage', { project: 'teleward', stage: 'other' }],
		['another project', { project: 'proxyloom', stage: 'demo' }],
		['no stage tag', { project: 'teleward' }],
		['no tags', {}],
	])('names nothing tagged for %s', (_name, tags) =>
		expect(
			Object.values(
				managedFromTagged(
					[
						{ arn: lb, tags },
						{ arn: sg, tags },
					],
					'demo',
					new Set(),
				),
			).flat(),
		).toEqual([]),
	);

	it('leaves out what the stack owns, by id or by ARN', () => {
		const found = managedFromTagged(
			[
				{ arn: sg, tags: ours },
				{ arn: lb, tags: ours },
			],
			'demo',
			new Set(['sg-0aaa1111', lb]),
		);
		expect(Object.values(found).flat()).toEqual([]);
	});

	it.each([
		'arn:aws:ec2:us-east-1:111111111111:security-group/sg-0aaa1111',
		'arn:aws:ec2:eu-north-1:111111111111:security-group/sg-0aaa1111/../x',
		'arn:aws:iam::111111111111:role/teleward-github-deploy',
		'arn:aws:ec2:eu-north-1:111111111111:instance/i-0abc',
	])('ignores the ARN %s', (candidate) =>
		expect(Object.values(managedFromTagged([{ arn: candidate, tags: ours }], 'demo', new Set())).flat()).toEqual([]),
	);

	it('finds the stages that still have tagged resources and no stack', () => {
		const resources = [
			{ arn: lb, tags: ours },
			{ arn: sg, tags: { project: 'teleward', stage: 'gone' } },
			{ arn: sg, tags: { project: 'teleward', stage: 'Bad_Stage' } },
			{ arn: sg, tags: { project: 'proxyloom', stage: 'theirs' } },
			{ arn: 'arn:aws:iam::111111111111:role/x', tags: { project: 'teleward', stage: 'role' } },
		];
		expect(orphanStages(resources, ['teleward-demo'])).toEqual(['teleward-gone']);
		expect(orphanStages(resources, [])).toEqual(['teleward-demo', 'teleward-gone']);
	});
});
