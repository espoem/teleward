// Post-deploy smoke steps against a live `teleward-<stage>` stack (.github/workflows/deploy.yml, docs/runbooks/production.md).
//
//   node scripts/aws-smoke.ts checks        --stack teleward-demo   health of the three services and the /rum route
//   node scripts/aws-smoke.ts pipeline      --stack teleward-demo   alert pipeline: EventBridge, SQS, the notifier applies the valid event, poison redrive to the DLQ
//   node scripts/aws-smoke.ts pool-snapshot --stack teleward-demo --out pool-before.json
//   node scripts/aws-smoke.ts pool-compare  --stack teleward-demo --before pool-before.json   compares the user pool before and after
//
// Real AWS only (eu-north-1, the credentials of the environment). Nothing here prints a token or a password.
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { CloudWatchLogsClient, FilterLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import {
	CognitoIdentityProviderClient,
	DescribeUserPoolCommand,
	GetUserPoolMfaConfigCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { DeleteMessageBatchCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import * as z from 'zod/mini';
import { STACK_NAME } from './aws-teardown-core.ts';
import {
	changedFields,
	EVENT_SOURCE,
	judgeDeadLetters,
	judgeHealth,
	judgeMfa,
	judgeNotifierLog,
	judgeRumRouting,
	pipelineEvents,
	poolSnapshot,
	StackOutputs,
} from './aws-smoke-core.ts';

const REGION = 'eu-north-1';

async function outputsOf(stack: string): Promise<StackOutputs> {
	const { Stacks } = await new CloudFormationClient({ region: REGION }).send(
		new DescribeStacksCommand({ StackName: stack }),
	);
	const raw = Object.fromEntries(
		(Stacks?.[0]?.Outputs ?? []).flatMap((o) => (o.OutputKey ? [[o.OutputKey, o.OutputValue ?? '']] : [])),
	);
	return z.parse(StackOutputs, raw);
}

async function get(url: string, init?: RequestInit) {
	const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
	return { status: response.status, contentType: response.headers.get('content-type'), body: await response.text() };
}

/** Retries a read until the load balancer has registered the new tasks, then reports what it last saw. */
async function eventually<T>(read: () => Promise<T>, ok: (value: T) => boolean, minutes: number): Promise<T> {
	const stop = Date.now() + minutes * 60_000;
	for (;;) {
		const value = await read().catch((error: unknown) => ({ error }) as unknown as T);
		if (ok(value) || Date.now() >= stop) return value;
		await sleep(10_000);
	}
}

async function checks(o: StackOutputs): Promise<string[]> {
	const problems: string[] = [];
	for (const [name, url] of [
		['api', o.ApiUrl],
		['media-gateway', o.MediaGatewayUrl],
	] as const) {
		const health = await eventually(
			() => get(`${url}/health`),
			(r) => 'status' in r && r.status === 200,
			10,
		);
		problems.push(
			...('status' in health
				? judgeHealth(name, health)
				: [`${name} /health failed: ${String((health as { error: unknown }).error)}`]),
		);
	}
	const web = await eventually(
		() => get(`${o.WebUrl}/`),
		(r) => 'status' in r && r.status === 200,
		10,
	);
	if (!('status' in web) || web.status !== 200) problems.push('the web app did not answer 200 on /');
	// A wrong content type is refused by the api's rum route; the web app would answer 404 HTML.
	const rum = await get(`${o.WebUrl}/rum/v1/traces`, {
		method: 'POST',
		headers: { 'content-type': 'text/plain' },
		body: 'x',
	});
	problems.push(...judgeRumRouting(rum));
	return problems;
}

async function pipeline(o: StackOutputs): Promise<string[]> {
	const events = pipelineEvents(new Date(), { valid: crypto.randomUUID(), poison: crypto.randomUUID() });
	const bus = new EventBridgeClient({ region: REGION });
	const sent = await bus.send(
		new PutEventsCommand({
			Entries: [events.valid, events.poison].map((event) => ({
				EventBusName: o.EventBusName,
				Source: EVENT_SOURCE,
				DetailType: event.detailType,
				Detail: event.detail,
			})),
		}),
	);
	if (sent.FailedEntryCount) return ['EventBridge rejected an event of the pipeline check'];
	console.log('pipeline: sent one valid and one poison event; waiting for the notifier to apply the valid one');
	// The valid event: the notifier's log line, from the rule through the queue to the function (not mere absence).
	const logs = new CloudWatchLogsClient({ region: REGION });
	const seen: string[] = [];
	const logStop = Date.now() + 5 * 60_000;
	let notifierProblems = judgeNotifierLog(seen, events.valid.id);
	while (notifierProblems.length > 0 && Date.now() < logStop) {
		seen.push(...(await notifierLines(logs, o.AlertNotifierLogGroup, events.valid.id)));
		notifierProblems = judgeNotifierLog(seen, events.valid.id);
		if (notifierProblems.length > 0) await sleep(10_000);
	}
	console.log('pipeline: waiting for the poison event to reach the DLQ');
	const sqs = new SQSClient({ region: REGION });
	const parked: string[] = [];
	// Three receives of 180 s each, then the move: about ten minutes. Allow fifteen.
	const stop = Date.now() + 15 * 60_000;
	while (Date.now() < stop) {
		const { Messages } = await sqs.send(
			new ReceiveMessageCommand({
				QueueUrl: o.AlertDeadLetterQueueUrl,
				MaxNumberOfMessages: 10,
				WaitTimeSeconds: 20,
				VisibilityTimeout: 30,
			}),
		);
		for (const message of Messages ?? []) parked.push(message.Body ?? '');
		if (judgeDeadLetters(parked, events).ok) break;
		if (parked.some((body) => body.includes(events.valid.id))) break;
	}
	// Remove only what this run sent, so a rerun starts clean and another run's evidence stays.
	const { Messages } = await sqs.send(
		new ReceiveMessageCommand({ QueueUrl: o.AlertDeadLetterQueueUrl, MaxNumberOfMessages: 10, VisibilityTimeout: 30 }),
	);
	const mine = (Messages ?? []).filter((m) => [events.poison.id, events.valid.id].some((id) => m.Body?.includes(id)));
	if (mine.length > 0) {
		await sqs.send(
			new DeleteMessageBatchCommand({
				QueueUrl: o.AlertDeadLetterQueueUrl,
				Entries: mine.map((m, i) => ({ Id: String(i), ReceiptHandle: m.ReceiptHandle ?? '' })),
			}),
		);
	}
	return [...notifierProblems, ...judgeDeadLetters(parked, events).problems];
}

/**
 * Every line of the notifier's log group that names the event. FilterLogEvents can return an empty page with a
 * token, so the pages are followed. Only a missing group is "no lines yet"; a denied or throttled call must fail the
 * smoke with its own error, not as "the notifier never logged".
 */
async function notifierLines(logs: CloudWatchLogsClient, logGroupName: string, eventId: string): Promise<string[]> {
	const lines: string[] = [];
	let nextToken: string | undefined;
	try {
		do {
			const page = await logs.send(
				new FilterLogEventsCommand({
					logGroupName,
					filterPattern: `"${eventId}"`,
					startTime: Date.now() - 10 * 60_000,
					...(nextToken ? { nextToken } : {}),
				}),
			);
			lines.push(...(page.events ?? []).map((entry) => entry.message ?? ''));
			nextToken = page.nextToken;
		} while (nextToken);
	} catch (error) {
		if (!(error instanceof Error) || error.name !== 'ResourceNotFoundException') throw error;
	}
	return lines;
}

async function describePool(o: StackOutputs) {
	const idp = new CognitoIdentityProviderClient({ region: REGION });
	const { UserPool } = await idp.send(new DescribeUserPoolCommand({ UserPoolId: o.UserPoolId }));
	if (!UserPool) throw new Error('Cognito returned no pool');
	const mfa = await idp.send(new GetUserPoolMfaConfigCommand({ UserPoolId: o.UserPoolId }));
	return { snapshot: poolSnapshot(UserPool, mfa), mfa };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: { stack: { type: 'string' }, out: { type: 'string' }, before: { type: 'string' } },
		strict: true,
	});
	if (env['AWS_ENDPOINT_URL']) throw new Error('The smoke targets a real stack; unset AWS_ENDPOINT_URL');
	if (env['AWS_REGION'] && env['AWS_REGION'] !== REGION) throw new Error(`AWS_REGION must be ${REGION}`);
	const stack = values.stack ?? '';
	if (!STACK_NAME.test(stack)) throw new Error('Pass --stack teleward-<stage>');
	const outputs = await outputsOf(stack);
	const [command] = positionals;
	let problems: string[];
	switch (command) {
		case 'checks':
			problems = await checks(outputs);
			break;
		case 'pipeline':
			problems = await pipeline(outputs);
			break;
		case 'pool-snapshot':
			if (!values.out) throw new Error('Pass --out FILE');
			const pool = await describePool(outputs);
			problems = judgeMfa(pool.mfa);
			writeFileSync(values.out, JSON.stringify(pool.snapshot));
			break;
		case 'pool-compare': {
			if (!values.before) throw new Error('Pass --before FILE');
			const before = z.parse(z.record(z.string(), z.unknown()), JSON.parse(readFileSync(values.before, 'utf8')));
			const after = await describePool(outputs);
			problems = [
				...changedFields(before, after.snapshot).map((field) => `UpdateUserPool changed ${field}`),
				...judgeMfa(after.mfa),
			];
			break;
		}
		default:
			throw new Error('Usage: aws-smoke.ts checks|pipeline|pool-snapshot|pool-compare --stack NAME');
	}
	for (const problem of problems) console.error(`SMOKE FAILED: ${problem}`);
	if (problems.length === 0) console.log(`smoke ${command}: ok`);
	return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2), process.env).catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		return 2;
	});
}
