// The decisions of the post-deploy smoke steps (aws-smoke.ts, .github/workflows/deploy.yml): what a stack's outputs
// must hold, the two events of the pipeline check, how to read the `/rum` answer, and what "the pool is unchanged"
// means. No AWS client here, so each rule has a test.
import * as z from 'zod/mini';
import type { UserPoolType } from '@aws-sdk/client-cognito-identity-provider';
import { AlertCloudEvent } from '../packages/monitoring-protocol/src/index.ts';
import { currentPreTokenTrigger, RESTATED } from './user-pool-update.ts';

const Https = z.url({ protocol: /^https$/ });

/** The outputs of the `teleward-<stage>` stack the smoke reads. Anything missing or malformed fails the smoke. */
export const StackOutputs = z.object({
	WebUrl: Https,
	ApiUrl: Https,
	MediaGatewayUrl: Https,
	UserPoolId: z.string().check(z.regex(/^eu-north-1_[A-Za-z0-9]+$/)),
	CognitoDomain: z.string().check(z.regex(/^[a-z0-9-]{1,63}$/)),
	EventBusName: z.string().check(z.regex(/^teleward-[a-z0-9]+$/)),
	AlertQueueUrl: Https,
	AlertDeadLetterQueueUrl: Https,
});
export type StackOutputs = z.infer<typeof StackOutputs>;

export const EVENT_SOURCE = 'teleward.monitoring';

export interface PipelineEvents {
	/** A well-formed `monitoring.alert.raised` CloudEvent: the notifier must apply it and leave nothing behind. */
	valid: { id: string; detailType: string; detail: string };
	/** An event the notifier cannot parse: it must fail three times and end in the dead-letter queue. */
	poison: { id: string; detailType: string; detail: string };
}

/** `ids` makes the ids explicit, so a test can name them. Distinct ids keep two smoke runs from deduplicating each other. */
export function pipelineEvents(now: Date, ids: { valid: string; poison: string }): PipelineEvents {
	const valid = AlertCloudEvent.parse({
		specversion: '1.0',
		id: ids.valid,
		source: EVENT_SOURCE,
		type: 'monitoring.alert.raised',
		time: now.toISOString(),
		aggregateversion: 1,
		data: {
			alertId: crypto.randomUUID(),
			stationId: 'icu-1',
			observationId: crypto.randomUUID(),
			severity: 'warning',
			code: 'smoke-test',
			value: '1',
			unit: null,
			createdAt: now.toISOString(),
		},
	});
	return {
		valid: { id: ids.valid, detailType: valid.type, detail: JSON.stringify(valid) },
		poison: {
			id: ids.poison,
			detailType: 'monitoring.alert.raised',
			detail: JSON.stringify({ id: ids.poison, smoke: 'poison' }),
		},
	};
}

export interface DeadLetterVerdict {
	ok: boolean;
	problems: string[];
}

/** What the dead-letter queue must hold at the end: the poison event, and never the valid one. */
export function judgeDeadLetters(bodies: readonly string[], events: PipelineEvents): DeadLetterVerdict {
	const problems: string[] = [];
	if (!bodies.some((body) => body.includes(events.poison.id)))
		problems.push('the poison event never reached the dead-letter queue');
	if (bodies.some((body) => body.includes(events.valid.id)))
		problems.push('the valid event reached the dead-letter queue: the notifier failed on it');
	return { ok: problems.length === 0, problems };
}

/**
 * `/rum` on the web origin must reach the api, not the web app. A wrong content type is rejected by the api's rum
 * route with a 415 problem document; the web app would answer an HTML 404 or a redirect.
 */
export function judgeRumRouting(response: { status: number; contentType: string | null }): string[] {
	const problems: string[] = [];
	if (response.status !== 415) problems.push(`/rum/v1/traces answered ${response.status}, expected 415 from the api`);
	if (!response.contentType?.startsWith('application/problem+json'))
		problems.push(
			`/rum/v1/traces answered ${response.contentType ?? 'no content type'}, expected application/problem+json`,
		);
	return problems;
}

/** What the media gateway and the api answer on `/health`. */
export function judgeHealth(name: string, response: { status: number; body: string }): string[] {
	return response.status === 200 && /"status"\s*:\s*"ok"/.test(response.body)
		? []
		: [`${name} /health answered ${response.status}`];
}

/** The pool as the update restates it: every restated field plus the pre-token trigger. Gap G-18 item 3. */
export function poolSnapshot(pool: UserPoolType): Record<string, unknown> {
	const fields = Object.fromEntries(RESTATED.filter((key) => pool[key] !== undefined).map((key) => [key, pool[key]]));
	const { UnusedAccountValidityDays: _retired, ...adminCreateUser } = pool.AdminCreateUserConfig ?? {};
	const { PreTokenGeneration: _legacy, PreTokenGenerationConfig: _config, ...triggers } = pool.LambdaConfig ?? {};
	return {
		...fields,
		...(pool.AdminCreateUserConfig ? { AdminCreateUserConfig: adminCreateUser } : {}),
		LambdaConfig: triggers,
		PreTokenTrigger: currentPreTokenTrigger(pool) ?? null,
		Name: pool.Name ?? null,
	};
}

/** The fields that changed between two snapshots, by name. Empty means the update restated the whole pool. */
export function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
	return [...keys]
		.filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null))
		.toSorted();
}
