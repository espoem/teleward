import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PutEventsCommand, type EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import { MAX_ATTEMPTS, MAX_BATCH, relayOnce, startOutboxRelay } from '../src/monitoring/outbox-relay.js';
import { createDatabase } from '../src/infrastructure/persistence/database.js';
import { createAlertNotifier } from '../../functions/src/alert-notifier/handler.js';
import { type ClinicalStack, CLINICIAN, startClinicalStack } from './support/clinical-stack.js';
import {
	acknowledge,
	drain,
	eventually,
	provisionAlertPipeline,
	receive,
	startFloci,
	type AlertPipeline,
	type Floci,
} from './support/floci.js';

// The whole path on local stand-ins: PostgreSQL (the outbox), the relay, EventBridge, SQS with a dead-letter queue
// (floci) and the notifier handler, with the SQS event source mapping played by `drain`.

let stack: ClinicalStack;
let floci: Floci;
let pipeline: AlertPipeline;
let patientId: string;
const ACKNOWLEDGE_HASH = createHash('sha256')
	.update(readFileSync(new URL('../../web/app/graphql/acknowledge-alert.graphql', import.meta.url), 'utf8'))
	.digest('hex');
type SimpleEvent = { Records: { messageId: string; body: string }[] };
/** The real handler, fed the plain records the SQS mapping would build (the SQS event type has more fields). */
const notifier = () => {
	const consume = createAlertNotifier(stack.pool, { info: () => undefined, error: () => undefined });
	return (event: SimpleEvent) => consume(event as Parameters<typeof consume>[0]);
};

beforeAll(async () => {
	[stack, floci] = await Promise.all([startClinicalStack(), startFloci()]);
	pipeline = await provisionAlertPipeline(floci);
	const response = await fetch(`${stack.base}/fhir/Patient`, {
		method: 'POST',
		headers: { authorization: `Bearer ${await stack.token(CLINICIAN)}`, 'content-type': 'application/fhir+json' },
		body: JSON.stringify({ resourceType: 'Patient', name: [{ text: 'Pipeline Patient' }], birthDate: '1970-01-01' }),
	});
	patientId = ((await response.json()) as { id: string }).id;
}, 180_000);

afterAll(async () => {
	await Promise.all([stack?.stop(), floci?.stop()]);
});

beforeEach(async () => {
	// Every test starts from an empty outbox, queue and notification table.
	await stack.pool.query('TRUNCATE outbox, monitoring_alert_notifications');
	await emptyQueues();
});

async function emptyQueues() {
	for (const url of [pipeline.queueUrl, pipeline.deadLetterUrl]) {
		for (let empty = 0; empty < 2;) {
			const messages = await receive(floci, url, 0);
			if (messages.length === 0) empty++;
			else {
				await acknowledge(
					floci,
					url,
					messages.map((message) => message.handle),
				);
			}
		}
	}
}

async function observe(code: string, value: string) {
	const response = await fetch(`${stack.base}/fhir/Observation`, {
		method: 'POST',
		headers: { authorization: `Bearer ${await stack.token(CLINICIAN)}`, 'content-type': 'application/fhir+json' },
		body: JSON.stringify({
			resourceType: 'Observation',
			status: 'final',
			code: { text: code },
			subject: { reference: `Patient/${patientId}` },
			effectiveDateTime: new Date().toISOString(),
			valueString: value,
		}),
	});
	return response.status;
}

const db = () => createDatabase(stack.pool);
const relay = () => relayOnce(db(), { client: floci.eventBridge, eventBusName: pipeline.busName });
const rows = async <T = Record<string, unknown>>(query: string) => (await stack.pool.query(query)).rows as T[];
const first = async <T>(query: string) => (await rows<T>(query))[0]!;
const notifications = () =>
	rows<{ event_id: string; summary: string; event_type: string }>(
		'SELECT * FROM monitoring_alert_notifications ORDER BY occurred_at',
	);

/** Counts the entries of every PutEvents call, so the batch size and the number of calls are observable. */
function countingClient(inner: Pick<EventBridgeClient, 'send'>) {
	const batches: number[] = [];
	return {
		batches,
		client: {
			send: (command: PutEventsCommand) => {
				batches.push(command.input.Entries?.length ?? 0);
				return inner.send(command);
			},
		} as unknown as Pick<EventBridgeClient, 'send'>,
	};
}

describe('alert pipeline on floci', () => {
	it('carries a raised Alert from the transaction to a notification', async () => {
		expect(await observe('Heart rate', '150')).toBe(201);
		const [pending] = await rows<{ id: string; published_at: Date | null; payload: { type: string } }>(
			'SELECT * FROM outbox',
		);
		expect(pending).toMatchObject({ published_at: null, payload: { type: 'monitoring.alert.raised' } });

		expect(await relay()).toEqual({ published: 1, failed: 0 });
		expect((await rows<{ published_at: Date | null }>('SELECT * FROM outbox'))[0]!.published_at).not.toBeNull();

		await eventually(
			async () => ((await drain(floci, pipeline.queueUrl, notifier())) > 0 ? true : undefined),
			'the message on the queue',
		);
		const [notification] = await notifications();
		expect(notification).toMatchObject({ event_id: pending!.id, event_type: 'monitoring.alert.raised' });
		expect(notification!.summary).toBe('CRITICAL Alert at icu-1: Heart rate 150');
		expect(notification!.summary).not.toContain('Pipeline Patient');
	});

	it('carries an acknowledgement as a second notification', async () => {
		await observe('SpO2', '80');
		const { id } = await first<{ id: string }>('SELECT id FROM monitoring_alerts');
		const response = await fetch(`${stack.base}/graphql`, {
			method: 'POST',
			headers: { authorization: `Bearer ${await stack.token(CLINICIAN)}`, 'content-type': 'application/json' },
			body: JSON.stringify({
				extensions: { persistedQuery: { version: 1, sha256Hash: ACKNOWLEDGE_HASH } },
				variables: { id },
			}),
		});
		expect(response.status).toBe(200);
		expect(await relay()).toEqual({ published: 2, failed: 0 });
		await eventually(async () => {
			await drain(floci, pipeline.queueUrl, notifier());
			return (await notifications()).length === 2 ? true : undefined;
		}, 'both notifications');
		expect((await notifications()).map((n) => n.event_type).toSorted()).toEqual([
			'monitoring.alert.acknowledged',
			'monitoring.alert.raised',
		]);
	});

	it('publishes in batches of at most 10 and loses nothing at 25 rows', async () => {
		for (let index = 0; index < 25; index++) expect(await observe('Heart rate', String(140 + index))).toBe(201);
		const { batches, client } = countingClient(floci.eventBridge);
		const results = [];
		for (let round = 0; round < 4; round++)
			results.push(await relayOnce(db(), { client, eventBusName: pipeline.busName }));
		expect(results.map((r) => r.published)).toEqual([10, 10, 5, 0]);
		expect(batches).toEqual([10, 10, 5]);
		expect(MAX_BATCH).toBe(10);
		expect(await rows('SELECT 1 FROM outbox WHERE published_at IS NULL')).toHaveLength(0);
	});

	it('reads FailedEntryCount: accepted entries are published, rejected ones keep their row and count an attempt', async () => {
		for (let index = 0; index < 3; index++) await observe('Heart rate', String(150 + index));
		const flaky = {
			send: async (command: PutEventsCommand) => {
				const entries = command.input.Entries ?? [];
				return {
					FailedEntryCount: 1,
					Entries: entries.map((_, index) =>
						index === 1 ? { ErrorCode: 'InternalFailure', ErrorMessage: 'boom' } : { EventId: `e-${index}` },
					),
				};
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		expect(await relayOnce(db(), { client: flaky, eventBusName: pipeline.busName })).toEqual({
			published: 2,
			failed: 1,
		});
		const remaining = await rows<{ attempts: number; published_at: Date | null }>(
			'SELECT * FROM outbox ORDER BY created_at, id',
		);
		expect(remaining.map((r) => r.published_at !== null)).toEqual([true, false, true]);
		expect(remaining.map((r) => r.attempts)).toEqual([0, 1, 0]);
		// The next real pass publishes the leftover and only it.
		const { batches, client } = countingClient(floci.eventBridge);
		expect(await relayOnce(db(), { client, eventBusName: pipeline.busName })).toEqual({ published: 1, failed: 0 });
		expect(batches).toEqual([1]);
	});

	it('does not trust a response that claims success but lists the wrong number of entries', async () => {
		await observe('Heart rate', '151');
		const odd = { send: async () => ({ FailedEntryCount: 0, Entries: [] }) } as unknown as Pick<
			EventBridgeClient,
			'send'
		>;
		expect(await relayOnce(db(), { client: odd, eventBusName: pipeline.busName })).toEqual({ published: 0, failed: 1 });
		expect((await rows<{ attempts: number }>('SELECT attempts FROM outbox'))[0]!.attempts).toBe(1);
	});

	it('keeps every row when EventBridge is unreachable, then publishes them once it is back', async () => {
		await observe('Heart rate', '152');
		const down = {
			send: async () => {
				throw new Error('connect ECONNREFUSED 127.0.0.1:1');
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		expect(await relayOnce(db(), { client: down, eventBusName: pipeline.busName })).toEqual({
			published: 0,
			failed: 1,
		});
		expect(await relay()).toEqual({ published: 1, failed: 0 });
	});

	it('leaves a row alone after too many failed attempts so it cannot block the rows behind it', async () => {
		await observe('Heart rate', '153');
		await stack.pool.query('UPDATE outbox SET attempts = $1', [MAX_ATTEMPTS]);
		await observe('Heart rate', '154');
		expect(await relay()).toEqual({ published: 1, failed: 0 });
		expect(await rows('SELECT 1 FROM outbox WHERE published_at IS NULL')).toHaveLength(1);
	});

	it('never publishes one row twice when relays run at the same time', async () => {
		for (let index = 0; index < 12; index++) await observe('Heart rate', String(160 + index));
		const { batches, client } = countingClient(floci.eventBridge);
		await Promise.all(Array.from({ length: 4 }, () => relayOnce(db(), { client, eventBusName: pipeline.busName })));
		await relayOnce(db(), { client, eventBusName: pipeline.busName });
		expect(batches.reduce((sum, size) => sum + size, 0)).toBe(12);
	});

	it('carries the trace context of the row in the published event', async () => {
		await observe('Heart rate', '155');
		const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
		await stack.pool.query('UPDATE outbox SET trace_context = $1', [JSON.stringify({ traceparent })]);
		const sent: string[] = [];
		const spy = {
			send: (command: PutEventsCommand) => {
				sent.push(command.input.Entries![0]!.Detail!);
				return floci.eventBridge.send(command);
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		await relayOnce(db(), { client: spy, eventBusName: pipeline.busName });
		expect(JSON.parse(sent[0]!)).toMatchObject({ traceparent, specversion: '1.0', type: 'monitoring.alert.raised' });
	});
});

describe('duplicate delivery (idempotent consumer)', () => {
	it('notifies once when the relay publishes the same row twice', async () => {
		await observe('Heart rate', '170');
		await relay();
		// A crash between PutEvents and the commit makes the relay publish the row again, under a new EventBridge id.
		await stack.pool.query('UPDATE outbox SET published_at = NULL');
		await relay();
		await eventually(async () => {
			await drain(floci, pipeline.queueUrl, notifier());
			return (await receive(floci, pipeline.queueUrl, 0)).length === 0 ? true : undefined;
		}, 'both copies consumed');
		await new Promise((resolve) => setTimeout(resolve, 1500));
		await drain(floci, pipeline.queueUrl, notifier());
		expect(await notifications()).toHaveLength(1);
	});

	it('notifies once when SQS delivers the same message twice in one batch', async () => {
		await observe('Heart rate', '171');
		const { payload } = await first<{ payload: object }>('SELECT payload FROM outbox');
		const body = JSON.stringify(payload);
		await floci.sqs.send(
			new SendMessageBatchCommand({
				QueueUrl: pipeline.queueUrl,
				Entries: [
					{ Id: 'a', MessageBody: body },
					{ Id: 'b', MessageBody: body },
				],
			}),
		);
		await eventually(
			async () => ((await drain(floci, pipeline.queueUrl, notifier())) > 0 ? true : undefined),
			'the messages',
		);
		expect(await notifications()).toHaveLength(1);
	});

	it('handles two consumers racing on the same event', async () => {
		await observe('Heart rate', '172');
		const { payload } = await first<{ payload: object }>('SELECT payload FROM outbox');
		const record = (id: string) => ({ Records: [{ messageId: id, body: JSON.stringify(payload) }] });
		const results = await Promise.all([notifier()(record('m1')), notifier()(record('m2'))]);
		expect(results.map((r) => r.batchItemFailures)).toEqual([[], []]);
		expect(await notifications()).toHaveLength(1);
	});
});

describe('poison messages', () => {
	const poison: [string, string][] = [
		['text that is no JSON', 'not json'],
		['JSON that is no CloudEvent', '{"hello":"world"}'],
		[
			'a CloudEvent with an id that is no uuid',
			JSON.stringify({
				specversion: '1.0',
				id: 'x',
				source: 's',
				type: 'monitoring.alert.raised',
				time: '2026-11-30T08:00:00Z',
				data: {},
			}),
		],
		[
			'a CloudEvent of a type the notifier does not know',
			JSON.stringify({
				specversion: '1.0',
				id: '0198b9a0-0000-7000-8000-000000000001',
				source: 's',
				type: 'monitoring.alert.deleted',
				time: '2026-11-30T08:00:00Z',
				data: {},
			}),
		],
		['an empty body', ''],
	];

	it.each(poison)('reports %s and writes nothing', async (_name, body) => {
		const result = await notifier()({ Records: [{ messageId: 'm0', body }] });
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'm0' }]);
		expect(await notifications()).toHaveLength(0);
	});

	it('still notifies the good messages around a poison one', async () => {
		await observe('Heart rate', '180');
		const { payload } = await first<{ payload: object }>('SELECT payload FROM outbox');
		const result = await notifier()({
			Records: [
				{ messageId: 'bad', body: 'not json' },
				{ messageId: 'good', body: JSON.stringify(payload) },
			],
		});
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'bad' }]);
		expect(await notifications()).toHaveLength(1);
	});

	it('parks a poison message in the dead-letter queue after three receives', async () => {
		await floci.sqs.send(
			new SendMessageBatchCommand({ QueueUrl: pipeline.queueUrl, Entries: [{ Id: 'p', MessageBody: 'not json' }] }),
		);
		const seen = new Set<number>();
		let failures = 0;
		const parked = await eventually(
			async () => {
				const messages = await receive(floci, pipeline.queueUrl, 1);
				for (const message of messages) seen.add(message.receiveCount);
				const result = await notifier()({ Records: messages.map(({ messageId, body }) => ({ messageId, body })) });
				failures += result.batchItemFailures.length - messages.length;
				const dead = await receive(floci, pipeline.deadLetterUrl, 0);
				return dead.length > 0 ? dead : undefined;
			},
			'the dead-letter queue',
			60_000,
		);
		expect(parked[0]!.body).toBe('not json');
		expect([...seen].toSorted()).toEqual([1, 2, 3]);
		// Every delivery of the poison message was reported as a failure, so SQS never deleted it.
		expect(failures).toBe(0);
		expect(await notifications()).toHaveLength(0);
	});
});

describe('relay runner', () => {
	it('publishes in the background and stops cleanly', async () => {
		const runner = startOutboxRelay(db(), { client: floci.eventBridge, eventBusName: pipeline.busName, pollMs: 50 });
		await observe('Heart rate', '190');
		await eventually(
			async () => ((await rows('SELECT 1 FROM outbox WHERE published_at IS NOT NULL')).length === 1 ? true : undefined),
			'the row published',
		);
		const started = Date.now();
		await runner.stop();
		expect(Date.now() - started).toBeLessThan(2000);
	});
});
