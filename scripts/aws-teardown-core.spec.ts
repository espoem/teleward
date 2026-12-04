import { describe, expect, it } from 'vitest';
import {
	classifyAwsError,
	deletionOrder,
	expiredStacks,
	expiresAtOf,
	managedArnsFromOutputs,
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
