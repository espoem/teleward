// The teardown of one stack: snapshot the database, delete the stack, then remove what Express Mode leaves behind.
// Every call goes through a Backend, so the order, the retries and the idempotence are tested without AWS
// (aws-teardown-run.spec.ts) and the same code runs against floci and the real account (aws-teardown.ts).
import {
	classifyAwsError,
	managedArnsFromOutputs,
	planLeftovers,
	snapshotIdentifier,
	type LeftoverAction,
	type ManagedArns,
	type StackSummary,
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

async function removeLeftovers(backend: Backend, recorded: ManagedArns, stack: string, o: RunOptions) {
	const deleted: LeftoverAction[] = [];
	const stop = o.clock.now() + o.deadlineMs;
	for (;;) {
		const { existing, rulesByLoadBalancer } = await backend.inspectManaged(recorded);
		const plan = planLeftovers(recorded, existing, rulesByLoadBalancer);
		if (plan.actions.length === 0 || o.dryRun) return { deleted, remaining: plan.actions, skipped: plan.skipped };
		for (const action of plan.actions) {
			try {
				await backend.deleteLeftover(action);
				deleted.push(action);
				o.log(`${stack}: deleted ${action.kind} ${action.arn}`);
			} catch (error) {
				const verdict = classifyAwsError(errorName(error));
				if (verdict === 'fail') throw error;
			}
		}
		// A delete is accepted before it finishes (a load balancer takes minutes), so look again after a pause.
		if (o.clock.now() >= stop) return { deleted, remaining: plan.actions, skipped: plan.skipped };
		await o.clock.sleep(o.pollMs);
	}
}

/**
 * Tears one stack down. Safe to run twice and to run twice at once: every step first looks at what exists, treats
 * "already gone" as done, and the snapshot name is fixed by the deployment, so two runs make one snapshot.
 */
/**
 * What the process reports after every stack was handled: a leftover that remains, and a recorded resource that was
 * left on purpose (a shared load balancer still bills), both fail the run and print as warnings.
 */
export function outcomeOf(reports: readonly StackReport[]): { failed: boolean; warnings: string[] } {
	const warnings = reports.flatMap((report) =>
		report.skipped.map((skipped) => `WARNING ${report.stack}: left in place, ${skipped.arn}: ${skipped.reason}`),
	);
	return { failed: warnings.length > 0 || reports.some((report) => report.leftoversRemaining.length > 0), warnings };
}

export async function tearDownStack(backend: Backend, name: string, o: RunOptions): Promise<StackReport> {
	const report: StackReport = {
		stack: name,
		snapshot: undefined,
		stackDeleted: false,
		leftoversDeleted: [],
		leftoversRemaining: [],
		skipped: [],
	};
	const stack = await backend.describeStack(name);
	if (!stack) {
		o.log(`${name}: no such stack (already deleted)`);
		report.stackDeleted = true;
		return report;
	}
	const recorded = managedArnsFromOutputs(stack.outputs);
	// Lambda functions CDK adds on its own (the ECR repository emptier, the default security group restrictor) log into
	// groups that no template declares and no retention covers. The stack name is a strict `teleward-` pattern.
	const strays = await backend.strayLogGroups(`/aws/lambda/${name}-`);
	recorded.logGroups = [...new Set([...recorded.logGroups, ...strays])];
	report.snapshot = await snapshotDatabase(backend, stack, o);
	if (o.dryRun) {
		o.log(
			`${name}: would delete the stack, then check ${Object.values(recorded).flat().length} Express-managed resource(s)`,
		);
		const leftovers = await removeLeftovers(backend, recorded, name, o);
		report.leftoversRemaining = leftovers.remaining;
		report.skipped = leftovers.skipped;
		return report;
	}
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
	o.log(`${name}: deleting the stack`);
	await backend.deleteStack(name);
	await waitFor(
		`${name} to be deleted`,
		async () => {
			const state = await backend.describeStack(name);
			if (!state || state.status === 'DELETE_COMPLETE') return true;
			if (state.status === 'DELETE_FAILED')
				throw new Error(`${name}: the stack delete failed (DELETE_FAILED); see the runbook`);
			return undefined;
		},
		o,
	);
	report.stackDeleted = true;
	const leftovers = await removeLeftovers(backend, recorded, name, o);
	report.leftoversDeleted = leftovers.deleted;
	report.leftoversRemaining = leftovers.remaining;
	report.skipped = leftovers.skipped;
	return report;
}
