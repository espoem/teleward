// The decisions of the teardown, free of any AWS client so they can be tested against recorded responses
// (docs/adr/0016). aws-teardown.ts reads AWS, calls these, and acts on what they return.
import * as z from 'zod/mini';

/** The stack names the teardown may touch. Anything else, such as another project's stack, is refused. */
export const STACK_NAME = /^teleward-[a-z][a-z0-9]{0,11}(?:-registry)?$/;
const EXPIRES_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * The backstop on a deployment's age: a stack older than this is torn down whatever its `expires-at` says. The longest
 * ttl is four hours counted from the end of a deploy that takes up to two, so eight hours is never a live deployment.
 */
export const HARD_MAX_AGE_HOURS = 8;

export interface StackSummary {
	name: string;
	status: string;
	tags: Readonly<Record<string, string>>;
	outputs: Readonly<Record<string, string>>;
	/** When the stack was first created; the backstop counts from it. Unset in a test that does not need it. */
	createdAt?: Date;
}

const Instant = z.pipe(
	z.string().check(z.regex(EXPIRES_AT)),
	z.transform((value) => new Date(value)),
);

/**
 * The instant the stack's `ExpiresAt` output names (an older stack: its `expires-at` tag), or undefined when it is
 * missing or not in the one accepted format.
 */
export function expiresAtOf(
	stack: Pick<StackSummary, 'tags'> & Partial<Pick<StackSummary, 'outputs'>>,
): Date | undefined {
	const parsed = z.safeParse(Instant, stack.outputs?.['ExpiresAt'] ?? stack.tags['expires-at']);
	return parsed.success && !Number.isNaN(parsed.data.getTime()) ? parsed.data : undefined;
}

const ALREADY_GONE = /^DELETE_(COMPLETE|IN_PROGRESS)$/;
/** A deploy (or its rollback) is still working on the stack: its owner is the deploy workflow, not the teardown. */
const BEING_DEPLOYED = /^(CREATE|UPDATE|ROLLBACK|IMPORT|REVIEW).*_IN_PROGRESS$|^UPDATE_COMPLETE_CLEANUP_IN_PROGRESS$/;

/**
 * The stacks whose time is up: tagged `project=teleward`, with a valid `expires-at` not after `now`, or older than
 * HARD_MAX_AGE_HOURS. A stack with no or a malformed tag is never expired by the tag (it is somebody's, or a mistake to
 * look at, not to delete), and a stack tagged for another project is never selected at all. Three rules keep the run
 * from hurting a deployment:
 *
 * - a stack being created or updated is skipped (the deploy owns it; the next run looks again);
 * - a stack already being deleted is left to finish, which makes a second run harmless;
 * - a stack stuck in DELETE_FAILED is retried on every run, expired or not: its earlier attempt only started because it
 *   had expired.
 */
export function expiredStacks(stacks: readonly StackSummary[], now: Date): StackSummary[] {
	return stacks.filter((stack) => {
		if (!STACK_NAME.test(stack.name) || stack.tags['project'] !== 'teleward' || ALREADY_GONE.test(stack.status))
			return false;
		if (stack.status === 'DELETE_FAILED') return true;
		const tooOld =
			stack.createdAt !== undefined && stack.createdAt.getTime() + HARD_MAX_AGE_HOURS * 3_600_000 <= now.getTime();
		if (BEING_DEPLOYED.test(stack.status) && !tooOld) return false;
		const expiresAt = expiresAtOf(stack);
		return tooOld || (expiresAt !== undefined && expiresAt.getTime() <= now.getTime());
	});
}

/** Application stacks first, then the registry stack they pull from, each group in name order. */
export function deletionOrder(stacks: readonly StackSummary[]): StackSummary[] {
	const registry = (stack: StackSummary) => stack.name.endsWith('-registry');
	return stacks.toSorted((a, b) => Number(registry(a)) - Number(registry(b)) || a.name.localeCompare(b.name));
}

/** `teleward-demo-20261204T130000Z`: unique per deployment, so a rerun of one teardown finds its own snapshot. */
export function snapshotIdentifier(stack: Pick<StackSummary, 'name' | 'tags'>, createdAt: Date): string {
	const stamp = (expiresAtOf(stack) ?? createdAt)
		.toISOString()
		.replace(/\.\d{3}Z$/, 'Z')
		.replace(/[-:]/g, '');
	return `${stack.name}-${stamp}`;
}

/** What Express Mode created for the services of one stack, as the stack's outputs recorded it before deletion. */
export interface ManagedArns {
	loadBalancers: string[];
	listenerRules: string[];
	targetGroups: string[];
	securityGroups: string[];
	logGroups: string[];
	certificates: string[];
	alarms: string[];
}

export const MANAGED_OUTPUTS = {
	ManagedLoadBalancerArns: 'loadBalancers',
	ManagedListenerRuleArns: 'listenerRules',
	ManagedTargetGroupArns: 'targetGroups',
	ManagedSecurityGroupArns: 'securityGroups',
	ManagedLogGroupArns: 'logGroups',
	ManagedCertificateArns: 'certificates',
	ManagedAlarmArns: 'alarms',
} as const satisfies Record<string, keyof ManagedArns>;

const ARN = /^arn:aws:[a-z0-9-]+:eu-north-1:\d{12}:[A-Za-z0-9:/_.*-]{1,500}$/;
const ArnList = z.array(z.string().check(z.regex(ARN)));

/** Parses the comma-joined output values. An ARN that does not match the pattern is dropped, never acted on. */
export function managedArnsFromOutputs(outputs: Readonly<Record<string, string>>): ManagedArns {
	const result: ManagedArns = {
		loadBalancers: [],
		listenerRules: [],
		targetGroups: [],
		securityGroups: [],
		logGroups: [],
		certificates: [],
		alarms: [],
	};
	for (const [output, key] of Object.entries(MANAGED_OUTPUTS)) {
		const candidates = (outputs[output] ?? '').split(',').filter((value) => value !== '');
		const valid = candidates.filter((value) => z.safeParse(ArnList, [value]).success);
		result[key] = [...new Set(valid)];
	}
	return result;
}

export type LeftoverKind =
	| 'listener-rule'
	| 'target-group'
	| 'load-balancer'
	| 'security-group'
	| 'log-group'
	| 'certificate'
	| 'metric-alarm';

export interface LeftoverAction {
	kind: LeftoverKind;
	arn: string;
}

export interface LeftoverPlan {
	actions: LeftoverAction[];
	/** Recorded resources that are not ours to delete, each with the reason. */
	skipped: { arn: string; reason: string }[];
}

/**
 * What to delete after the stack is gone. `existing` is the subset of the recorded ARNs that still exists, and
 * `rulesByLoadBalancer` lists the non-default listener rules of each existing load balancer. The order is the order
 * AWS accepts: rules, then target groups, then the balancer, then the security groups it held, then log groups, alarms
 * and the certificate.
 * The shared balancer is deleted only when every rule left on it is one of ours: another Express service of the
 * account may be using it.
 */
export function planLeftovers(
	recorded: ManagedArns,
	existing: ReadonlySet<string>,
	rulesByLoadBalancer: ReadonlyMap<string, readonly string[]>,
): LeftoverPlan {
	const plan: LeftoverPlan = { actions: [], skipped: [] };
	const still = (arns: readonly string[]) => arns.filter((arn) => existing.has(arn));
	for (const arn of still(recorded.listenerRules)) plan.actions.push({ kind: 'listener-rule', arn });
	for (const arn of still(recorded.targetGroups)) plan.actions.push({ kind: 'target-group', arn });
	const ownRules = new Set(recorded.listenerRules);
	for (const arn of still(recorded.loadBalancers)) {
		const foreign = (rulesByLoadBalancer.get(arn) ?? []).filter((rule) => !ownRules.has(rule));
		if (foreign.length > 0) {
			plan.skipped.push({ arn, reason: `${foreign.length} listener rule(s) that are not ours still route through it` });
		} else {
			plan.actions.push({ kind: 'load-balancer', arn });
		}
	}
	const balancerSkipped = plan.skipped.length > 0;
	for (const arn of still(recorded.securityGroups)) {
		if (balancerSkipped)
			plan.skipped.push({ arn, reason: 'the shared load balancer stays, and so do its security groups' });
		else plan.actions.push({ kind: 'security-group', arn });
	}
	for (const arn of still(recorded.logGroups)) plan.actions.push({ kind: 'log-group', arn });
	for (const arn of still(recorded.alarms)) plan.actions.push({ kind: 'metric-alarm', arn });
	// The load balancer's listener holds the certificate until the balancer is gone, so it goes last.
	for (const arn of still(recorded.certificates)) plan.actions.push({ kind: 'certificate', arn });
	return plan;
}

/** Whether a failed AWS call is a finished one (the resource is gone), a busy one to retry until the deadline, or a failure. */
export function classifyAwsError(errorName: string): 'done' | 'retry' | 'fail' {
	if (/NotFound|DoesNotExist|ResourceNotFoundException/.test(errorName)) return 'done';
	if (
		/InUse|DependencyViolation|OperationNotPermitted|InvalidDBInstanceState|Throttl|RequestLimitExceeded|ConcurrentOperation/.test(
			errorName,
		)
	)
		return 'retry';
	return 'fail';
}

/** A resource the Resource Groups Tagging API returned: the ARN and its tags. */
export interface TaggedResource {
	arn: string;
	tags: Readonly<Record<string, string>>;
}

/** `teleward-demo` gives `demo`; the registry stack and any other name give undefined. */
export const stageOf = (stackName: string): string | undefined =>
	/^teleward-([a-z][a-z0-9]{0,11})$/.exec(stackName)?.[1];

const KINDS: readonly [RegExp, keyof ManagedArns][] = [
	[/^arn:aws:elasticloadbalancing:eu-north-1:\d{12}:loadbalancer\/app\/[A-Za-z0-9-]+\/[0-9a-f]+$/, 'loadBalancers'],
	[
		/^arn:aws:elasticloadbalancing:eu-north-1:\d{12}:listener-rule\/app\/[A-Za-z0-9-]+\/[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+$/,
		'listenerRules',
	],
	[/^arn:aws:elasticloadbalancing:eu-north-1:\d{12}:targetgroup\/[A-Za-z0-9-]+\/[0-9a-f]+$/, 'targetGroups'],
	[/^arn:aws:ec2:eu-north-1:\d{12}:security-group\/sg-[0-9a-f]+$/, 'securityGroups'],
	[/^arn:aws:acm:eu-north-1:\d{12}:certificate\/[0-9a-f-]+$/, 'certificates'],
	[/^arn:aws:cloudwatch:eu-north-1:\d{12}:alarm:[A-Za-z0-9_.-]+$/, 'alarms'],
];

const emptyManaged = (): ManagedArns => ({
	loadBalancers: [],
	listenerRules: [],
	targetGroups: [],
	securityGroups: [],
	logGroups: [],
	certificates: [],
	alarms: [],
});

/** The union of two sets of ARNs, without duplicates. */
export function mergeManaged(a: ManagedArns, b: ManagedArns): ManagedArns {
	const merged = emptyManaged();
	for (const key of Object.keys(merged) as (keyof ManagedArns)[]) merged[key] = [...new Set([...a[key], ...b[key]])];
	return merged;
}

/**
 * What Express created for one stage, found by its tags instead of the stack's outputs (which are gone once the stack
 * is, and are never written if a deploy failed before the stack finished). A resource counts only with
 * `project=teleward` and `stage=<stage>`, so a live deployment of another stage and any other project's resource are
 * never named. `ownIds` are the physical ids of the stack's own resources (CloudFormation deletes those; a security
 * group of the VPC is not an Express leftover): they are left out.
 */
export function managedFromTagged(
	resources: readonly TaggedResource[],
	stage: string,
	ownIds: ReadonlySet<string>,
): ManagedArns {
	const found = emptyManaged();
	for (const resource of resources) {
		if (resource.tags['project'] !== 'teleward' || resource.tags['stage'] !== stage) continue;
		if (ownIds.has(resource.arn) || ownIds.has(resource.arn.split('/').pop() ?? '')) continue;
		const kind = KINDS.find(([pattern]) => pattern.test(resource.arn))?.[1];
		if (kind) found[kind].push(resource.arn);
	}
	return mergeManaged(emptyManaged(), found);
}

/**
 * The stages that still have tagged Express resources although no stack of that stage exists any more: the leftovers
 * of a teardown that was interrupted, or of a deploy that failed before it wrote its outputs. Each is a stack name to
 * sweep. A stage with a stack in any state is left to that stack's own teardown.
 */
export function orphanStages(resources: readonly TaggedResource[], stackNames: readonly string[]): string[] {
	const stages = new Set<string>();
	for (const resource of resources) {
		const stage = resource.tags['stage'];
		if (resource.tags['project'] === 'teleward' && stage !== undefined && KINDS.some(([p]) => p.test(resource.arn)))
			stages.add(stage);
	}
	return [...stages]
		.map((stage) => `teleward-${stage}`)
		.filter((name) => STACK_NAME.test(name) && !stackNames.includes(name))
		.toSorted();
}
