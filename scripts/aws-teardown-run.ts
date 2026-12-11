// The teardown of one stack: snapshot the database, delete the stack, then remove what Express Mode leaves behind.
// Every call goes through a Backend, so the order, the retries and the idempotence are tested without AWS
// (aws-teardown-run.spec.ts) and the same code runs against floci and the real account (aws-teardown.ts).
import {
	classifyAwsError,
	managedArnsFromOutputs,
	managedFromTagged,
	mergeManaged,
	planLeftovers,
	snapshotIdentifier,
	stageOf,
	type LeftoverAction,
	type ManagedArns,
	type StackSummary,
	type TaggedResource,
} from './aws-teardown-core.ts';

export interface DatabaseState {
	status: string;
}

export interface Backend {
	describeStack(name: string): Promise<(StackSummary & { createdAt: Date }) | undefined>;
	describeDatabase(identifier: string): Promise<DatabaseState | undefined>;
	describeSnapshot(identifier: string): Promise<{ status: string } | undefined>;
	createSnapshot(databaseIdentifier: string, snapshotIdentifier: string): Promise<void>;
	deleteStack(name: string): Promise<void>;
	/** Which of the recorded ARNs still exist, and the non-default rules of each existing load balancer. */
	inspectManaged(recorded: ManagedArns): Promise<{ existing: Set<string>; rulesByLoadBalancer: Map<string, string[]> }>;
	deleteLeftover(action: LeftoverAction): Promise<void>;
	/** ARNs of the log groups whose name starts with `prefix`: what CDK's own custom-resource functions leave behind. */
	strayLogGroups(prefix: string): Promise<string[]>;
	/** Every Express-type resource (load balancer, rule, target group, security group, certificate, alarm) tagged `project=teleward`. */
	taggedResources(): Promise<TaggedResource[]>;
	/**
	 * Network interfaces Lambda left `available` after the stack's VPC functions were deleted (described
	 * `AWS Lambda VPC ENI-<stack>-…`). Lambda removes them itself, but not always before the teardown gives up.
	 */
	detachedFunctionInterfaces(stack: string): Promise<string[]>;
	deleteNetworkInterface(id: string): Promise<void>;
	/** The physical ids of the resources the stack itself owns (CloudFormation deletes those, never the sweep). */
	stackResourceIds(name: string): Promise<Set<string>>;
}

export interface Clock {
	now(): number;
	sleep(ms: number): Promise<void>;
}

export interface RunOptions {
	dryRun: boolean;
	/** The longest any one wait (snapshot, stack delete, leftovers) may take. */
	deadlineMs: number;
	pollMs: number;
	clock: Clock;
	log: (line: string) => void;
}

export interface StackReport {
	stack: string;
	snapshot: string | undefined;
	stackDeleted: boolean;
	leftoversDeleted: LeftoverAction[];
	/** What a dry run would delete; empty in a real run. */
	leftoversPlanned: LeftoverAction[];
	leftoversRemaining: LeftoverAction[];
	skipped: { arn: string; reason: string }[];
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : String(error));

/** Polls `check` until it returns a value, or throws at the deadline. */
async function waitFor<T>(what: string, check: () => Promise<T | undefined>, o: RunOptions): Promise<T> {
	const stop = o.clock.now() + o.deadlineMs;
	for (;;) {
		const value = await check();
		if (value !== undefined) return value;
		if (o.clock.now() >= stop) throw new Error(`Timed out waiting for ${what}`);
		await o.clock.sleep(o.pollMs);
	}
}

/** Runs `call`, retrying while AWS says the resource is busy; a missing resource counts as done. */
async function retrying(what: string, call: () => Promise<void>, o: RunOptions): Promise<void> {
	await waitFor(
		what,
		async () => {
			try {
				await call();
				return true;
			} catch (error) {
				const verdict = classifyAwsError(errorName(error));
				if (verdict === 'done') return true;
				if (verdict === 'retry') return undefined;
				throw error;
			}
		},
		o,
	);
}

async function snapshotDatabase(
	backend: Backend,
	stack: StackSummary & { createdAt: Date },
	o: RunOptions,
): Promise<string | undefined> {
	const identifier = stack.outputs['DatabaseInstanceIdentifier'];
	if (!identifier) return undefined;
	if (!(await backend.describeDatabase(identifier))) {
		o.log(`${stack.name}: database ${identifier} is already gone`);
		return undefined;
	}
	const snapshot = snapshotIdentifier(stack, stack.createdAt);
	if (!(await backend.describeSnapshot(snapshot))) {
		if (o.dryRun) {
			o.log(`${stack.name}: would snapshot ${identifier} as ${snapshot}`);
			return snapshot;
		}
		o.log(`${stack.name}: snapshotting ${identifier} as ${snapshot}`);
		await retrying(
			`the database ${identifier} to accept a snapshot`,
			async () => {
				try {
					await backend.createSnapshot(identifier, snapshot);
				} catch (error) {
					// A concurrent run made it first: that one is ours too.
					if (errorName(error) !== 'DBSnapshotAlreadyExistsFault') throw error;
				}
			},
			o,
		);
	}
	if (o.dryRun) return snapshot;
	await waitFor(
		`snapshot ${snapshot}`,
		async () => {
			const state = await backend.describeSnapshot(snapshot);
			if (state?.status === 'failed') throw new Error(`Snapshot ${snapshot} failed; the database is kept`);
			return state?.status === 'available' ? true : undefined;
		},
		o,
	);
	o.log(`${stack.name}: snapshot ${snapshot} is available`);
	return snapshot;
}

/**
 * Deletes what the plan says, until nothing is left or the deadline passes. A delete AWS refuses outright (the role may
 * not touch an untagged resource, say) is logged and left in `remaining`, and the others are still tried: one refusal
 * must not leave the rest of a billed set standing.
 */
async function removeLeftovers(backend: Backend, recorded: ManagedArns, stack: string, o: RunOptions) {
	const deleted: LeftoverAction[] = [];
	const refused = new Map<string, LeftoverAction>();
	const stop = o.clock.now() + o.deadlineMs;
	for (;;) {
		const { existing, rulesByLoadBalancer } = await backend.inspectManaged(recorded);
		const plan = planLeftovers(recorded, existing, rulesByLoadBalancer);
		if (o.dryRun) return { deleted, planned: plan.actions, remaining: [], skipped: plan.skipped };
		const todo = plan.actions.filter((action) => !refused.has(action.arn));
		if (todo.length === 0) return { deleted, planned: [], remaining: [...refused.values()], skipped: plan.skipped };
		for (const action of todo) {
			try {
				await backend.deleteLeftover(action);
				deleted.push(action);
				o.log(`${stack}: deleted ${action.kind} ${action.arn}`);
			} catch (error) {
				if (classifyAwsError(errorName(error)) !== 'fail') continue;
				refused.set(action.arn, action);
				o.log(`${stack}: ${errorName(error)} deleting ${action.kind} ${action.arn}; left for the runbook`);
			}
		}
		// A delete is accepted before it finishes (a load balancer takes minutes), so look again after a pause.
		if (o.clock.now() >= stop)
			return { deleted, planned: [], remaining: [...todo, ...refused.values()], skipped: plan.skipped };
		await o.clock.sleep(o.pollMs);
	}
}

/** Log groups no template declares: CDK's own functions, and the groups of the services of the stack. */
async function strayGroups(backend: Backend, name: string): Promise<string[]> {
	const found = await Promise.all(
		[`/aws/lambda/${name}-`, `/teleward/${name}/`].map((prefix) => backend.strayLogGroups(prefix)),
	);
	return found.flat();
}

/**
 * What to sweep for one stack: the ARNs its outputs recorded, the Express resources found by tag (they survive the
 * outputs), and the log groups by prefix. Nothing of the stack's own resources.
 */
async function discover(
	backend: Backend,
	name: string,
	outputs: Readonly<Record<string, string>>,
	own: ReadonlySet<string>,
) {
	const stage = stageOf(name);
	const tagged = stage ? managedFromTagged(await backend.taggedResources(), stage, own) : undefined;
	const recorded = mergeManaged(managedArnsFromOutputs(outputs), tagged ?? managedArnsFromOutputs({}));
	recorded.logGroups = [...new Set([...recorded.logGroups, ...(await strayGroups(backend, name))])];
	return recorded;
}

/**
 * What the process reports after every stack was handled: a leftover that remains, and a recorded resource that was
 * left on purpose (a shared load balancer still bills), both fail the run and print as warnings. A dry run lists what it
 * would delete in `leftoversPlanned` and never fails for it.
 */
export function outcomeOf(reports: readonly StackReport[]): { failed: boolean; warnings: string[] } {
	const warnings = reports.flatMap((report) =>
		report.skipped.map((skipped) => `WARNING ${report.stack}: left in place, ${skipped.arn}: ${skipped.reason}`),
	);
	return { failed: warnings.length > 0 || reports.some((report) => report.leftoversRemaining.length > 0), warnings };
}

const MAX_DELETE_ATTEMPTS = 3;

/** Waits for the delete to end. DELETE_FAILED is a result, not an error: the caller sweeps and tries again. */
async function waitForDeletion(backend: Backend, name: string, o: RunOptions): Promise<'deleted' | 'failed'> {
	return waitFor(
		`${name} to be deleted`,
		async () => {
			const state = await backend.describeStack(name);
			if (!state || state.status === 'DELETE_COMPLETE') return 'deleted' as const;
			if (state.status === 'DELETE_FAILED') return 'failed' as const;
			return undefined;
		},
		o,
	);
}

/**
 * Tears one stack down. Safe to run twice and to run twice at once: every step first looks at what exists, treats
 * "already gone" as done, and the snapshot name is fixed by the deployment, so two runs make one snapshot.
 *
 * Express leaves its load balancer, rules, target groups and security groups behind, and they sit in the stack's
 * subnets and VPC, so the stack's own delete fails (DELETE_FAILED) until they are gone. The order is therefore: delete
 * the stack; if it fails, sweep the leftovers (found by tag as well as by the recorded outputs) and delete again, up to
 * MAX_DELETE_ATTEMPTS times; sweep once more after it is gone. A stack that is already gone is still swept, by tag, so
 * an interrupted run or a deploy that never wrote its outputs cannot orphan a billed load balancer.
 */
export async function tearDownStack(backend: Backend, name: string, o: RunOptions): Promise<StackReport> {
	const report: StackReport = {
		stack: name,
		snapshot: undefined,
		stackDeleted: false,
		leftoversDeleted: [],
		leftoversPlanned: [],
		leftoversRemaining: [],
		skipped: [],
	};
	const sweep = async (recorded: ManagedArns) => {
		const leftovers = await removeLeftovers(backend, recorded, name, o);
		report.leftoversDeleted.push(...leftovers.deleted);
		report.leftoversPlanned = leftovers.planned;
		report.leftoversRemaining = leftovers.remaining;
		report.skipped = leftovers.skipped;
	};
	const stack = await backend.describeStack(name);
	if (!stack) {
		o.log(`${name}: no such stack (already deleted); sweeping what is tagged for it`);
		report.stackDeleted = true;
		await sweep(await discover(backend, name, {}, new Set()));
		return report;
	}
	const own = await backend.stackResourceIds(name);
	let recorded = await discover(backend, name, stack.outputs, own);
	report.snapshot = await snapshotDatabase(backend, stack, o);
	if (o.dryRun) {
		o.log(
			`${name}: would delete the stack, then sweep ${Object.values(recorded).flat().length} Express-managed resource(s)`,
		);
		await sweep(recorded);
		return report;
	}
	let failedAlready = stack.status === 'DELETE_FAILED';
	for (let attempt = 1; ; attempt++) {
		if (!failedAlready) {
			await waitFor(
				`${name} to leave its in-progress state`,
				async () => {
					const state = await backend.describeStack(name);
					return !state || !state.status.endsWith('_IN_PROGRESS') || state.status === 'DELETE_IN_PROGRESS'
						? true
						: undefined;
				},
				o,
			);
			o.log(`${name}: deleting the stack${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
			await backend.deleteStack(name);
		}
		const result = failedAlready ? 'failed' : await waitForDeletion(backend, name, o);
		if (result === 'deleted') break;
		if (attempt >= MAX_DELETE_ATTEMPTS)
			throw new Error(`${name}: the stack delete failed (DELETE_FAILED) ${attempt} times; see the runbook`);
		o.log(`${name}: the stack delete failed; removing the Express leftovers that hold its network, then retrying`);
		for (const id of await backend.detachedFunctionInterfaces(name)) {
			await backend.deleteNetworkInterface(id);
			o.log(`${name}: deleted the detached Lambda network interface ${id}`);
		}
		recorded = await discover(backend, name, stack.outputs, own);
		await sweep(recorded);
		failedAlready = false;
	}
	report.stackDeleted = true;
	await sweep(await discover(backend, name, stack.outputs, own));
	return report;
}
