import { describe, expect, it } from 'vitest';
import { snapshotIdentifier, type LeftoverAction, type ManagedArns, type StackSummary } from './aws-teardown-core.ts';
import {
	outcomeOf,
	tearDownStack,
	type StackReport,
	type Backend,
	type Clock,
	type RunOptions,
} from './aws-teardown-run.ts';

const ACCOUNT = '111111111111';
const arn = (service: string, resource: string) => `arn:aws:${service}:eu-north-1:${ACCOUNT}:${resource}`;
const LB = arn('elasticloadbalancing', 'loadbalancer/app/ecs-express-gateway-alb-1a2b3c4d/50dc6c495c0c9188');
const RULES = ['1', '2', '3'].map((n) =>
	arn('elasticloadbalancing', `listener-rule/app/ecs-express-gateway-alb-1a2b3c4d/50dc6c495c0c9188/aaaa/rule${n}`),
);
const TGS = ['web', 'api', 'media'].map((n) =>
	arn('elasticloadbalancing', `targetgroup/ecs-express-gateway-tg-${n}/73e2d6bc24d8a067`),
);
const SGS = [arn('ec2', 'security-group/sg-0aaa1111'), arn('ec2', 'security-group/sg-0bbb2222')];
const LOGS = [arn('logs', 'log-group:/aws/ecs/teleward-demo-web:*')];
const CERTS = [arn('acm', 'certificate/9f1c0d2e-0000-4000-8000-000000000001')];
const ALARMS = [arn('cloudwatch', 'alarm:TargetTracking-service/teleward-demo/teleward-demo-web-AlarmHigh')];
const STRAY = arn('logs', 'log-group:/aws/lambda/teleward-demo-registry-CustomAutoDeleteFunction:*');

const OUTPUTS = {
	DatabaseInstanceIdentifier: 'teleward-demo-database',
	ManagedLoadBalancerArns: [LB, LB, LB].join(','),
	ManagedListenerRuleArns: RULES.join(','),
	ManagedTargetGroupArns: TGS.join(','),
	ManagedSecurityGroupArns: SGS.join(','),
	ManagedLogGroupArns: LOGS.join(','),
	ManagedCertificateArns: CERTS.join(','),
	ManagedAlarmArns: ALARMS.join(','),
};
const TAGS = { project: 'teleward', 'expires-at': '2026-12-04T13:00:00Z' };

class AwsError extends Error {
	constructor(name: string) {
		super(name);
		this.name = name;
	}
}

/** A small in-memory account. Deletes of load balancers and stacks finish only after `lag` polls, as the real ones do. */
class FakeAccount implements Backend {
	stack: (StackSummary & { createdAt: Date }) | undefined = {
		name: 'teleward-demo',
		status: 'CREATE_COMPLETE',
		tags: TAGS,
		outputs: OUTPUTS,
		createdAt: new Date('2026-12-04T12:00:00Z'),
	};
	database: { status: string } | undefined = { status: 'available' };
	snapshots = new Map<string, { status: string; polls: number }>();
	live = new Set<string>([...RULES, ...TGS, LB, ...SGS, ...LOGS, ...CERTS, ...ALARMS, STRAY]);
	strayPrefixes: string[] = [];
	foreignRules: string[] = [];
	calls: string[] = [];
	deleteLag = 2;
	private deleting = new Map<string, number>();
	private stackDeletePolls = 0;
	/** Security groups refuse deletion until the balancer is gone, as the real ones do (its network interfaces). */
	failSecurityGroupDelete = true;

	async describeStack(name: string) {
		if (!this.stack || this.stack.name !== name) return undefined;
		if (this.stack.status === 'DELETE_IN_PROGRESS' && ++this.stackDeletePolls > this.deleteLag) this.stack = undefined;
		return this.stack;
	}
	async describeDatabase() {
		return this.database;
	}
	async describeSnapshot(id: string) {
		const snapshot = this.snapshots.get(id);
		if (snapshot && snapshot.status === 'creating' && ++snapshot.polls > 1) snapshot.status = 'available';
		return snapshot ? { status: snapshot.status } : undefined;
	}
	async createSnapshot(_db: string, id: string) {
		this.calls.push(`snapshot ${id}`);
		if (this.snapshots.has(id)) throw new AwsError('DBSnapshotAlreadyExistsFault');
		this.snapshots.set(id, { status: 'creating', polls: 0 });
	}
	async deleteStack(name: string) {
		this.calls.push(`delete-stack ${name}`);
		if (this.stack && this.stack.status !== 'DELETE_IN_PROGRESS') {
			this.stack = { ...this.stack, status: 'DELETE_IN_PROGRESS' };
			this.stackDeletePolls = 0;
			// Express removes its own resources with the service, except what a bug or a failure leaves.
			for (const gone of [...TGS, LB, ...SGS]) this.live.delete(gone);
		}
	}
	async inspectManaged(recorded: ManagedArns) {
		for (const [target, polls] of this.deleting) {
			if (polls + 1 >= this.deleteLag) {
				this.live.delete(target);
				this.deleting.delete(target);
			} else this.deleting.set(target, polls + 1);
		}
		const all = Object.values(recorded).flat();
		const existing = new Set(all.filter((value) => this.live.has(value)));
		const rules = new Map<string, string[]>();
		for (const balancer of recorded.loadBalancers) {
			if (existing.has(balancer))
				rules.set(balancer, [...recorded.listenerRules.filter((rule) => this.live.has(rule)), ...this.foreignRules]);
		}
		return { existing, rulesByLoadBalancer: rules };
	}
	async strayLogGroups(prefix: string) {
		this.strayPrefixes.push(prefix);
		return this.live.has(STRAY) ? [STRAY] : [];
	}
	async deleteLeftover(action: LeftoverAction) {
		this.calls.push(`${action.kind} ${action.arn.split('/').pop()}`);
		if (!this.live.has(action.arn)) throw new AwsError(`${action.kind}NotFound`);
		if (action.kind === 'security-group' && this.live.has(LB)) throw new AwsError('DependencyViolation');
		if (action.kind === 'load-balancer') this.deleting.set(action.arn, this.deleting.get(action.arn) ?? 0);
		else this.live.delete(action.arn);
	}
}

function options(overrides: Partial<RunOptions> = {}): RunOptions & { lines: string[]; elapsed: () => number } {
	let time = 0;
	const lines: string[] = [];
	const clock: Clock = { now: () => time, sleep: async (ms) => void (time += ms) };
	return {
		dryRun: false,
		deadlineMs: 10 * 60_000,
		pollMs: 15_000,
		clock,
		log: (line) => lines.push(line),
		lines,
		elapsed: () => time,
		...overrides,
	};
}

describe('tearDownStack', () => {
	it('snapshots first, deletes the stack, then removes what Express left, in the order AWS accepts', async () => {
		const account = new FakeAccount();
		const report = await tearDownStack(account, 'teleward-demo', options());
		const order = account.calls.map((call) => call.split(' ')[0]);
		expect(order.indexOf('snapshot')).toBeLessThan(order.indexOf('delete-stack'));
		expect(report.snapshot).toBe('teleward-demo-20261204T130000Z');
		expect(report.stackDeleted).toBe(true);
		// The stack delete took the balancer, target groups and security groups with it; the rules and the log group remained.
		expect(report.leftoversDeleted.map((action) => action.kind)).toEqual([
			'listener-rule',
			'listener-rule',
			'listener-rule',
			'log-group',
			'log-group',
			'metric-alarm',
			'certificate',
		]);
		// A log group no template declares (a CDK custom-resource function's) is found by the stack-name prefix.
		expect(account.strayPrefixes).toEqual(['/aws/lambda/teleward-demo-']);
		expect(report.leftoversRemaining).toEqual([]);
		expect(account.live.size).toBe(0);
	});

	it('deletes a leftover balancer after its rules and target groups, and its security groups last', async () => {
		const account = new FakeAccount();
		account.deleteStack = async function (this: FakeAccount, name: string) {
			this.calls.push(`delete-stack ${name}`);
			this.stack = { ...this.stack!, status: 'DELETE_IN_PROGRESS' };
		};
		const report = await tearDownStack(account, 'teleward-demo', options());
		const kinds = report.leftoversDeleted.map((action) => action.kind);
		expect(kinds.indexOf('listener-rule')).toBeLessThan(kinds.indexOf('target-group'));
		expect(kinds.indexOf('target-group')).toBeLessThan(kinds.indexOf('load-balancer'));
		expect(kinds.indexOf('load-balancer')).toBeLessThan(kinds.indexOf('security-group'));
		expect(report.leftoversRemaining).toEqual([]);
		expect(account.live.size).toBe(0);
	});

	it('leaves a shared balancer, and the groups it holds, when another service still has a rule on it', async () => {
		const account = new FakeAccount();
		account.deleteStack = async function (this: FakeAccount, name: string) {
			this.stack = { ...this.stack!, status: 'DELETE_IN_PROGRESS' };
			this.calls.push(`delete-stack ${name}`);
		};
		account.foreignRules = [
			arn(
				'elasticloadbalancing',
				'listener-rule/app/ecs-express-gateway-alb-1a2b3c4d/50dc6c495c0c9188/aaaa/someone-else',
			),
		];
		const report = await tearDownStack(account, 'teleward-demo', options());
		expect(account.live.has(LB)).toBe(true);
		expect(report.skipped.map((skip) => skip.arn)).toContain(LB);
		expect(report.skipped.map((skip) => skip.arn)).toEqual(expect.arrayContaining(SGS));
		expect(report.leftoversDeleted.map((action) => action.kind)).not.toContain('load-balancer');
		// A balancer left on purpose still bills: it is a warning and a failed run, never a quiet success.
		const outcome = outcomeOf([report]);
		expect(outcome.failed).toBe(true);
		expect(outcome.warnings.join('\n')).toContain(`WARNING teleward-demo: left in place, ${LB}`);
	});

	it('reports success only for a run that left nothing behind', () => {
		const clean = { stack: 'teleward-demo', leftoversRemaining: [], skipped: [] } as unknown as StackReport;
		expect(outcomeOf([clean])).toEqual({ failed: false, warnings: [] });
		expect(
			outcomeOf([{ ...clean, leftoversRemaining: [{ kind: 'security-group', arn: SGS[0]! }] } as never]).failed,
		).toBe(true);
	});

	it('is idempotent: a second run finds nothing and takes no second snapshot', async () => {
		const account = new FakeAccount();
		await tearDownStack(account, 'teleward-demo', options());
		const calls = account.calls.length;
		const again = await tearDownStack(account, 'teleward-demo', options());
		expect(again.stackDeleted).toBe(true);
		expect(again.leftoversDeleted).toEqual([]);
		expect(account.calls).toHaveLength(calls);
		expect(account.snapshots.size).toBe(1);
	});

	it('reuses the snapshot a concurrent run already made', async () => {
		const account = new FakeAccount();
		const id = snapshotIdentifier({ name: 'teleward-demo', tags: TAGS }, new Date());
		account.snapshots.set(id, { status: 'available', polls: 0 });
		await tearDownStack(account, 'teleward-demo', options());
		expect(account.calls.filter((call) => call.startsWith('snapshot'))).toEqual([]);
	});

	it('treats a snapshot another run creates between the check and the call as ours', async () => {
		const account = new FakeAccount();
		const original = account.createSnapshot.bind(account);
		account.createSnapshot = async (db, id) => {
			account.snapshots.set(id, { status: 'available', polls: 0 });
			return original(db, id);
		};
		const report = await tearDownStack(account, 'teleward-demo', options());
		expect(report.stackDeleted).toBe(true);
	});

	it('waits while the database is busy and keeps the stack if the snapshot fails', async () => {
		const account = new FakeAccount();
		let attempts = 0;
		account.createSnapshot = async () => {
			if (++attempts < 3) throw new AwsError('InvalidDBInstanceStateFault');
			account.snapshots.set('x', { status: 'failed', polls: 0 });
		};
		account.describeSnapshot = async (id) => (id === 'x' || attempts < 3 ? undefined : { status: 'failed' });
		await expect(tearDownStack(account, 'teleward-demo', options())).rejects.toThrow(/failed; the database is kept/);
		expect(account.stack?.status).toBe('CREATE_COMPLETE');
		expect(account.calls).not.toContain('delete-stack teleward-demo');
	});

	it('does not delete the stack when the snapshot never becomes available before the deadline', async () => {
		const account = new FakeAccount();
		account.describeSnapshot = async () => ({ status: 'creating' });
		await expect(tearDownStack(account, 'teleward-demo', options({ deadlineMs: 60_000 }))).rejects.toThrow(
			/Timed out waiting for snapshot/,
		);
		expect(account.calls.some((call) => call.startsWith('delete-stack'))).toBe(false);
	});

	it('fails loudly when the stack delete fails, and says where to look', async () => {
		const account = new FakeAccount();
		account.describeStack = async () => ({
			...account.stack!,
			status: account.calls.some((c) => c.startsWith('delete-stack')) ? 'DELETE_FAILED' : 'CREATE_COMPLETE',
		});
		await expect(tearDownStack(account, 'teleward-demo', options())).rejects.toThrow(/DELETE_FAILED/);
	});

	it('waits for a stack that is still being created', async () => {
		const account = new FakeAccount();
		account.stack = { ...account.stack!, status: 'CREATE_IN_PROGRESS' };
		let polls = 0;
		const original = account.describeStack.bind(account);
		account.describeStack = async (name) => {
			if (++polls === 3 && account.stack?.status === 'CREATE_IN_PROGRESS')
				account.stack = { ...account.stack, status: 'CREATE_COMPLETE' };
			return original(name);
		};
		const run = options();
		await tearDownStack(account, 'teleward-demo', run);
		expect(run.elapsed()).toBeGreaterThan(0);
		expect(account.stack).toBeUndefined();
	});

	it('reports a missing stack as already deleted', async () => {
		const account = new FakeAccount();
		account.stack = undefined;
		const report = await tearDownStack(account, 'teleward-demo', options());
		expect(report).toMatchObject({ stackDeleted: true, snapshot: undefined });
	});

	it('gives up on a stuck security group at the deadline and reports it as remaining', async () => {
		const account = new FakeAccount();
		account.deleteStack = async function (this: FakeAccount, name: string) {
			this.stack = { ...this.stack!, status: 'DELETE_IN_PROGRESS' };
			this.calls.push(`delete-stack ${name}`);
		};
		account.deleteLeftover = async (action) => {
			if (action.kind === 'load-balancer') throw new AwsError('ResourceInUse');
			account.live.delete(action.arn);
		};
		const report = await tearDownStack(account, 'teleward-demo', options({ deadlineMs: 120_000 }));
		expect(report.leftoversRemaining.map((action) => action.kind)).toContain('load-balancer');
	});

	it('stops on an error it does not know, instead of retrying it forever', async () => {
		const account = new FakeAccount();
		account.deleteStack = async function (this: FakeAccount) {
			this.stack = { ...this.stack!, status: 'DELETE_IN_PROGRESS' };
		};
		account.deleteLeftover = async () => {
			throw new AwsError('AccessDenied');
		};
		await expect(tearDownStack(account, 'teleward-demo', options())).rejects.toThrow('AccessDenied');
	});

	describe('dry run', () => {
		it('reads and reports, and changes nothing', async () => {
			const account = new FakeAccount();
			const run = options({ dryRun: true });
			const report = await tearDownStack(account, 'teleward-demo', run);
			expect(account.calls).toEqual([]);
			expect(account.stack?.status).toBe('CREATE_COMPLETE');
			expect(report.snapshot).toBe('teleward-demo-20261204T130000Z');
			expect(run.lines.join('\n')).toMatch(/would snapshot teleward-demo-database as teleward-demo-20261204T130000Z/);
			expect(report.leftoversRemaining.length).toBeGreaterThan(0);
		});
	});
});
