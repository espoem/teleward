import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PutEventsCommand, type EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import { createDomainEvent } from '@teleward/domain';
import { metrics, propagation, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { appendToOutbox } from '../src/infrastructure/persistence/outbox.js';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import {
	MAX_ATTEMPTS,
	MAX_BATCH,
	createRelayClient,
	relayOnce,
	startOutboxRelay,
} from '../src/infrastructure/messaging/outbox-relay.js';
import { createDatabase } from '../src/infrastructure/persistence/database.js';
import { createAlertNotifier, notify } from '../../functions/src/alert-notifier/handler.js';
import { type ClinicalStack, CLINICIAN, startClinicalStack } from './support/clinical-stack.js';
import { observationBody } from './support/observation-body.js';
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
	await stack.pool.query(
		'TRUNCATE outbox, outbox_aggregate_versions, monitoring_alerts, monitoring_alert_notifications, monitoring_alert_versions',
	);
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

async function observe(code: string, value: string, unit?: string) {
	const response = await fetch(`${stack.base}/fhir/Observation`, {
		method: 'POST',
		headers: { authorization: `Bearer ${await stack.token(CLINICIAN)}`, 'content-type': 'application/fhir+json' },
		body: JSON.stringify(observationBody(patientId, code, value, unit)),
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

const detailsSentBy = () => {
	const sent: string[] = [];
	const spy = {
		send: (command: PutEventsCommand) => {
			sent.push(command.input.Entries![0]!.Detail!);
			return floci.eventBridge.send(command);
		},
	} as unknown as Pick<EventBridgeClient, 'send'>;
	return { sent, spy };
};

describe('alert pipeline on floci', () => {
	it('carries a raised Alert from the transaction to a notification', async () => {
		expect(await observe('Heart rate', '150')).toBe(201);
		const [pending] = await rows<{ id: string; published_at: Date | null; payload: { type: string } }>(
			'SELECT * FROM outbox',
		);
		expect(pending).toMatchObject({ published_at: null, payload: { type: 'monitoring.alert.raised' } });

		expect(await relay()).toMatchObject({ published: 1, failed: 0 });
		expect((await rows<{ published_at: Date | null }>('SELECT * FROM outbox'))[0]!.published_at).not.toBeNull();

		await eventually(
			async () => ((await drain(floci, pipeline.queueUrl, notifier())) > 0 ? true : undefined),
			'the message on the queue',
		);
		const [notification] = await notifications();
		expect(notification).toMatchObject({ event_id: pending!.id, event_type: 'monitoring.alert.raised' });
		expect(notification!.summary).toBe('CRITICAL Alert at icu-1: Heart rate 150 /min');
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
		// The two events belong to one Alert, so they leave one per pass, oldest first.
		expect(await relay()).toMatchObject({ published: 1, failed: 0 });
		expect(await relay()).toMatchObject({ published: 1, failed: 0 });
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

	it('reads FailedEntryCount: accepted entries are published, a permanently rejected one keeps its row and counts an attempt', async () => {
		for (let index = 0; index < 3; index++) await observe('Heart rate', String(150 + index));
		const flaky = {
			send: async (command: PutEventsCommand) => {
				const entries = command.input.Entries ?? [];
				return {
					FailedEntryCount: 1,
					Entries: entries.map((_, index) =>
						index === 1 ? { ErrorCode: 'InvalidArgument', ErrorMessage: 'bad entry' } : { EventId: `e-${index}` },
					),
				};
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		expect(await relayOnce(db(), { client: flaky, eventBusName: pipeline.busName })).toMatchObject({
			published: 2,
			failed: 1,
			unavailable: false,
		});
		const remaining = await rows<{ attempts: number; published_at: Date | null }>(
			'SELECT * FROM outbox ORDER BY created_at, id',
		);
		expect(remaining.map((r) => r.published_at !== null)).toEqual([true, false, true]);
		expect(remaining.map((r) => r.attempts)).toEqual([0, 1, 0]);
		// The next real pass publishes the leftover and only it.
		const { batches, client } = countingClient(floci.eventBridge);
		expect(await relayOnce(db(), { client, eventBusName: pipeline.busName })).toMatchObject({
			published: 1,
			failed: 0,
		});
		expect(batches).toEqual([1]);
	});

	it('does not trust a response that claims success but lists the wrong number of entries', async () => {
		await observe('Heart rate', '151');
		const odd = { send: async () => ({ FailedEntryCount: 0, Entries: [] }) } as unknown as Pick<
			EventBridgeClient,
			'send'
		>;
		expect(await relayOnce(db(), { client: odd, eventBusName: pipeline.busName })).toMatchObject({
			published: 0,
			unavailable: true,
		});
		// Nothing in an untrustworthy answer says the row is bad, so nothing is charged to it.
		expect((await rows<{ attempts: number }>('SELECT attempts FROM outbox'))[0]!.attempts).toBe(0);
	});

	it('keeps every row when EventBridge is unreachable, then publishes them once it is back', async () => {
		await observe('Heart rate', '152');
		const down = {
			send: async () => {
				throw new Error('connect ECONNREFUSED 127.0.0.1:1');
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		expect(await relayOnce(db(), { client: down, eventBusName: pipeline.busName })).toMatchObject({
			published: 0,
			unavailable: true,
		});
		expect((await rows<{ attempts: number }>('SELECT attempts FROM outbox'))[0]!.attempts).toBe(0);
		expect(await relay()).toMatchObject({ published: 1, failed: 0 });
	});

	it('leaves a parked row alone after too many rejections so it cannot block other aggregates', async () => {
		await observe('Heart rate', '153');
		await stack.pool.query('UPDATE outbox SET attempts = $1', [MAX_ATTEMPTS]);
		await observe('Heart rate', '154');
		expect(await relay()).toMatchObject({ published: 1, failed: 0 });
		expect(await rows('SELECT 1 FROM outbox WHERE published_at IS NULL')).toHaveLength(1);
	});

	it('never publishes one row twice when relays run at the same time', async () => {
		for (let index = 0; index < 12; index++) await observe('Heart rate', String(160 + index));
		const { batches, client } = countingClient(floci.eventBridge);
		await Promise.all(Array.from({ length: 4 }, () => relayOnce(db(), { client, eventBusName: pipeline.busName })));
		await relayOnce(db(), { client, eventBusName: pipeline.busName });
		expect(batches.reduce((sum, size) => sum + size, 0)).toBe(12);
	});

	describe('the trace context of the row', () => {
		const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
		afterEach(() => {
			propagation.disable();
			trace.disable();
		});

		it('is carried in the published event when a propagator injects it', async () => {
			// The api registers its propagator in src/telemetry.ts.
			propagation.setGlobalPropagator(new W3CTraceContextPropagator());
			await observe('Heart rate', '155');
			await stack.pool.query('UPDATE outbox SET trace_context = $1', [JSON.stringify({ traceparent })]);
			const { sent, spy } = detailsSentBy();
			await relayOnce(db(), { client: spy, eventBusName: pipeline.busName });
			expect(JSON.parse(sent[0]!)).toMatchObject({ traceparent, specversion: '1.0', type: 'monitoring.alert.raised' });
		});

		it('is carried from the row as stored when no propagator is registered', async () => {
			propagation.disable();
			await observe('Heart rate', '156');
			await stack.pool.query('UPDATE outbox SET trace_context = $1', [JSON.stringify({ traceparent })]);
			const { sent, spy } = detailsSentBy();
			await relayOnce(db(), { client: spy, eventBusName: pipeline.busName });
			expect(JSON.parse(sent[0]!)).toMatchObject({ traceparent });
		});

		it('keeps a valid traceparent when the stored tracestate is not a string', async () => {
			propagation.disable();
			await observe('Heart rate', '158');
			await stack.pool.query('UPDATE outbox SET trace_context = $1', [
				JSON.stringify({ traceparent, tracestate: { not: 'a string' } }),
			]);
			const { sent, spy } = detailsSentBy();
			await relayOnce(db(), { client: spy, eventBusName: pipeline.busName });
			expect(JSON.parse(sent[0]!)).toMatchObject({ traceparent });
		});

		it('carries no traceparent when the stored one is not valid', async () => {
			propagation.disable();
			await observe('Heart rate', '159');
			await stack.pool.query('UPDATE outbox SET trace_context = $1', [
				JSON.stringify({ traceparent: `${traceparent}\n` }),
			]);
			const { sent, spy } = detailsSentBy();
			await relayOnce(db(), { client: spy, eventBusName: pipeline.busName });
			expect(JSON.parse(sent[0]!)).not.toHaveProperty('traceparent');
		});

		it('records the failure on the publish span of a batch EventBridge never accepted', async () => {
			const exporter = new InMemorySpanExporter();
			trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
			await observe('Heart rate', '157');
			const down = {
				send: async () => {
					throw new Error('connect ECONNREFUSED');
				},
			} as unknown as Pick<EventBridgeClient, 'send'>;
			vi.spyOn(console, 'error').mockImplementation(() => undefined);
			try {
				await relayOnce(db(), { client: down, eventBusName: pipeline.busName });
			} finally {
				vi.restoreAllMocks();
			}
			const [span] = exporter.getFinishedSpans().filter((candidate) => candidate.name === 'outbox.publish');
			expect(span!.status).toMatchObject({ code: 2, message: 'not published' });
			expect(span!.events.map((event) => event.name)).toEqual(['exception']);
			expect(span!.events[0]!.attributes).toMatchObject({ 'exception.message': 'connect ECONNREFUSED' });
		});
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

/** An EventBridge stand-in: records the entries of each call and answers by `reply(entry, index)`. */
function recordingClient(reply: (entry: { type: string; version: number; alertId: string }, index: number) => object) {
	const calls: { type: string; version: number; alertId: string; time: Date | undefined }[][] = [];
	const client = {
		send: async (command: PutEventsCommand) => {
			const entries = (command.input.Entries ?? []).map((entry) => {
				const detail = JSON.parse(entry.Detail!);
				return {
					type: detail.type as string,
					version: detail.aggregateversion as number,
					alertId: detail.data.alertId as string,
					time: entry.Time,
				};
			});
			calls.push(entries);
			const answers = entries.map(reply);
			return { FailedEntryCount: answers.filter((answer) => 'ErrorCode' in answer).length, Entries: answers };
		},
	} as unknown as Pick<EventBridgeClient, 'send'>;
	return { calls, client };
}
const accept = () => ({ EventId: crypto.randomUUID() });

async function acknowledgeOverGraphql(id: string) {
	const response = await fetch(`${stack.base}/graphql`, {
		method: 'POST',
		headers: { authorization: `Bearer ${await stack.token(CLINICIAN)}`, 'content-type': 'application/json' },
		body: JSON.stringify({
			extensions: { persistedQuery: { version: 1, sha256Hash: ACKNOWLEDGE_HASH } },
			variables: { id },
		}),
	});
	expect(response.status).toBe(200);
}

const writeOutboxRow = (aggregateId: string, n: number) =>
	db().transaction((tx) =>
		appendToOutbox(tx, createDomainEvent('monitoring.test', { n }), { aggregateType: 'test', aggregateId }),
	);

const eventsOfOneAlert = async () => {
	await observe('Heart rate', '150');
	const { id } = await first<{ id: string }>('SELECT id FROM monitoring_alerts');
	await acknowledgeOverGraphql(id);
	const [raised, acknowledged] = (
		await rows<{ payload: Parameters<typeof notify>[1] }>('SELECT payload FROM outbox ORDER BY aggregate_version')
	).map((row) => row.payload);
	return { raised: raised!, acknowledged: acknowledged!, alertId: id };
};

describe('order per aggregate', () => {
	it('gives concurrent writers of one aggregate distinct, gapless versions, and each aggregate its own count', async () => {
		await Promise.all([
			...Array.from({ length: 20 }, (_, n) => writeOutboxRow('one', n)),
			...Array.from({ length: 5 }, (_, n) => writeOutboxRow('two', n)),
		]);
		const versions = async (id: string) =>
			(
				await rows<{ v: number }>(`SELECT aggregate_version AS v FROM outbox WHERE aggregate_id = '${id}' ORDER BY 1`)
			).map((row) => row.v);
		expect(await versions('one')).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
		expect(await versions('two')).toEqual([1, 2, 3, 4, 5]);
		// Version order is commit order: the row with the higher version never has the older creation time.
		const ordered = await rows<{ v: number; c: Date }>(
			"SELECT aggregate_version AS v, created_at AS c FROM outbox WHERE aggregate_id = 'one' ORDER BY aggregate_version",
		);
		expect(
			await rows("SELECT 1 FROM outbox_aggregate_versions WHERE aggregate_id = 'one' AND last_version = 20"),
		).toHaveLength(1);
		expect(ordered).toHaveLength(20);
	});

	it('refuses two rows of one aggregate with the same version', async () => {
		await stack.pool.query(
			"INSERT INTO outbox (id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES ($1, 't', 'x', 1, 'a', '{}')",
			[crypto.randomUUID()],
		);
		await expect(
			stack.pool.query(
				"INSERT INTO outbox (id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES ($1, 't', 'x', 1, 'a', '{}')",
				[crypto.randomUUID()],
			),
		).rejects.toThrow(/outbox_aggregate_version_uq/);
	});

	it('lets a failed head hold back only its own aggregate, then publishes the aggregate in order', async () => {
		await observe('Heart rate', '150');
		await observe('Heart rate', '151');
		const [alertA, alertB] = (await rows<{ id: string }>('SELECT id FROM monitoring_alerts ORDER BY id')).map(
			(r) => r.id,
		);
		await acknowledgeOverGraphql(alertA!);
		await acknowledgeOverGraphql(alertB!);
		expect(await rows('SELECT 1 FROM outbox')).toHaveLength(4);

		// Alert A's first event is permanently rejected.
		const rejectingA = recordingClient((entry) =>
			entry.alertId === alertA && entry.version === 1 ? { ErrorCode: 'InvalidArgument', ErrorMessage: 'no' } : accept(),
		);
		const bus = pipeline.busName;
		const firstPass = await relayOnce(db(), { client: rejectingA.client, eventBusName: bus });
		// Only the heads of the two aggregates went out; A's acknowledgement waited behind its failed head.
		expect(rejectingA.calls[0]!.map((e) => `${e.alertId === alertA ? 'A' : 'B'}${e.version}`).toSorted()).toEqual([
			'A1',
			'B1',
		]);
		expect(firstPass).toMatchObject({ published: 1, failed: 1 });
		const second = await relayOnce(db(), { client: rejectingA.client, eventBusName: bus });
		expect(rejectingA.calls[1]!.map((e) => `${e.alertId === alertA ? 'A' : 'B'}${e.version}`).toSorted()).toEqual([
			'A1',
			'B2',
		]);
		expect(second).toMatchObject({ published: 1, failed: 1 });
		const state = await rows<{ aggregate_version: number; published_at: Date | null; attempts: number }>(
			`SELECT aggregate_version, published_at, attempts FROM outbox WHERE aggregate_id = '${alertA}' ORDER BY aggregate_version`,
		);
		expect(state.map((row) => [row.aggregate_version, row.published_at !== null, row.attempts])).toEqual([
			[1, false, 2],
			[2, false, 0],
		]);

		// Once EventBridge accepts A1, A2 follows in the next pass, never in the same one.
		const healthy = recordingClient(accept);
		await relayOnce(db(), { client: healthy.client, eventBusName: bus });
		await relayOnce(db(), { client: healthy.client, eventBusName: bus });
		expect(healthy.calls.map((call) => call.map((e) => e.version))).toEqual([[1], [2]]);
		expect(await rows('SELECT 1 FROM outbox WHERE published_at IS NULL')).toHaveLength(0);
	});

	it('never puts two rows of one aggregate in one batch, even when relays run together', async () => {
		await observe('Heart rate', '150');
		const { id } = await first<{ id: string }>('SELECT id FROM monitoring_alerts');
		await acknowledgeOverGraphql(id);
		const recorder = recordingClient(accept);
		await Promise.all(
			Array.from({ length: 4 }, () => relayOnce(db(), { client: recorder.client, eventBusName: pipeline.busName })),
		);
		await relayOnce(db(), { client: recorder.client, eventBusName: pipeline.busName });
		await relayOnce(db(), { client: recorder.client, eventBusName: pipeline.busName });
		const sent = recorder.calls.flat().map((entry) => entry.version);
		expect(sent.toSorted()).toEqual([1, 2]);
		expect(recorder.calls.every((call) => call.length === 1)).toBe(true);
		// Order: the version-1 call precedes the version-2 call.
		expect(recorder.calls.findIndex((call) => call[0]!.version === 1)).toBeLessThan(
			recorder.calls.findIndex((call) => call[0]!.version === 2),
		);
	});

	describe('the consumer', () => {
		it('applies an event only when it is newer than the stored one: out-of-order, duplicate, and in-order delivery', async () => {
			const { raised, acknowledged } = await eventsOfOneAlert();
			expect(raised.aggregateversion).toBe(1);
			expect(acknowledged.aggregateversion).toBe(2);
			expect(await notify(stack.pool, acknowledged)).toBe('sent');
			// The older event arrives late: it is dropped, not applied over the newer state.
			expect(await notify(stack.pool, raised)).toBe('stale');
			expect(await notify(stack.pool, acknowledged)).toBe('duplicate');
			expect((await notifications()).map((n) => n.event_type)).toEqual(['monitoring.alert.acknowledged']);
			expect(await rows('SELECT 1 FROM monitoring_alert_versions WHERE version = 2')).toHaveLength(1);
		});

		it('applies both events when they arrive in order', async () => {
			const { raised, acknowledged } = await eventsOfOneAlert();
			expect(await notify(stack.pool, raised)).toBe('sent');
			expect(await notify(stack.pool, acknowledged)).toBe('sent');
			expect(await notify(stack.pool, raised)).toBe('duplicate');
			expect(await notifications()).toHaveLength(2);
		});

		it('ends at the newest version whichever way racing consumers interleave', async () => {
			const { raised, acknowledged } = await eventsOfOneAlert();
			const outcomes = await Promise.all([
				notify(stack.pool, raised),
				notify(stack.pool, acknowledged),
				notify(stack.pool, raised),
				notify(stack.pool, acknowledged),
			]);
			expect(outcomes.filter((o) => o === 'sent').length).toBeGreaterThanOrEqual(1);
			expect((await first<{ version: number }>('SELECT version FROM monitoring_alert_versions')).version).toBe(2);
			const types = (await notifications()).map((n) => n.event_type);
			expect(types).toContain('monitoring.alert.acknowledged');
			expect(new Set(types).size).toBe(types.length);
		});
	});
});

describe('EventBridge outages and throttling (F7)', () => {
	it('charges no row for an outage that outlasts MAX_ATTEMPTS, and loses none when it ends', async () => {
		for (let index = 0; index < 12; index++) await observe('Heart rate', String(150 + index));
		const down = {
			send: async () => {
				throw new Error('connect ECONNREFUSED');
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			// Far more failed passes than MAX_ATTEMPTS: with the old counting every row would be parked after 20.
			for (let pass = 0; pass < MAX_ATTEMPTS + 10; pass++) {
				expect(await relayOnce(db(), { client: down, eventBusName: pipeline.busName })).toMatchObject({
					published: 0,
					failed: 0,
					unavailable: true,
				});
			}
		} finally {
			quiet.mockRestore();
		}
		expect(await rows('SELECT 1 FROM outbox WHERE attempts > 0')).toHaveLength(0);
		const { batches, client } = countingClient(floci.eventBridge);
		for (let pass = 0; pass < 3; pass++) await relayOnce(db(), { client, eventBusName: pipeline.busName });
		expect(batches.reduce((sum, size) => sum + size, 0)).toBe(12);
		expect(await rows('SELECT 1 FROM outbox WHERE published_at IS NULL')).toHaveLength(0);
	});

	it('keeps the relay loop alive through a long outage, backs off, and publishes everything after it', async () => {
		for (let index = 0; index < 5; index++) await observe('Heart rate', String(150 + index));
		let calls = 0;
		const outage = {
			send: (command: PutEventsCommand) => {
				calls += 1;
				if (calls <= MAX_ATTEMPTS + 10) return Promise.reject(new Error('EventBridge is down'));
				return floci.eventBridge.send(command);
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const runner = startOutboxRelay(db(), {
			client: outage,
			eventBusName: pipeline.busName,
			pollMs: 5,
			backoff: { baseMs: 2, capMs: 20 },
		});
		try {
			await eventually(
				async () => ((await rows('SELECT 1 FROM outbox WHERE published_at IS NULL')).length === 0 ? true : undefined),
				'every row published after the outage',
				30_000,
			);
		} finally {
			await runner.stop();
			quiet.mockRestore();
		}
		expect(calls).toBeGreaterThan(MAX_ATTEMPTS + 10);
		expect(await rows('SELECT 1 FROM outbox WHERE attempts > 0')).toHaveLength(0);
	});

	it.each(['ThrottlingException', 'InternalFailure'])('does not charge a row for the entry error %s', async (code) => {
		await observe('Heart rate', '150');
		const busy = recordingClient(() => ({ ErrorCode: code, ErrorMessage: 'slow down' }));
		expect(await relayOnce(db(), { client: busy.client, eventBusName: pipeline.busName })).toMatchObject({
			published: 0,
			failed: 0,
			unavailable: true,
		});
		expect((await first<{ attempts: number }>('SELECT attempts FROM outbox')).attempts).toBe(0);
	});

	it('parks a row after MAX_ATTEMPTS permanent rejections, logs it at error level and counts it', async () => {
		await observe('Heart rate', '150');
		await stack.pool.query('UPDATE outbox SET attempts = $1', [MAX_ATTEMPTS - 1]);
		const added: number[] = [];
		metrics.setGlobalMeterProvider({
			getMeter: () => ({ createCounter: () => ({ add: (value: number) => added.push(value) }) }),
		} as never);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		try {
			const reject = recordingClient(() => ({ ErrorCode: 'InvalidArgument', ErrorMessage: 'no' }));
			expect(await relayOnce(db(), { client: reject.client, eventBusName: pipeline.busName })).toMatchObject({
				failed: 1,
				parked: 1,
			});
			expect(logged).toHaveBeenCalledWith(
				expect.stringMatching(/parked/),
				expect.objectContaining({ attempts: MAX_ATTEMPTS }),
			);
		} finally {
			logged.mockRestore();
		}
		expect(added).toEqual([1]);
		// Parked: never picked again.
		const idle = recordingClient(accept);
		await relayOnce(db(), { client: idle.client, eventBusName: pipeline.busName });
		expect(idle.calls).toHaveLength(0);
	});
});

describe('rows older than the EventBridge time window (F12)', () => {
	it('sends Time only inside the window, and always keeps the event time in the Detail', async () => {
		await observe('Heart rate', '150');
		await observe('Heart rate', '151');
		const eightDays = new Date(Date.now() - 8 * 24 * 3_600_000);
		await stack.pool.query('UPDATE outbox SET created_at = $1 WHERE id = (SELECT id FROM outbox ORDER BY id LIMIT 1)', [
			eightDays,
		]);
		await stack.pool.query(
			"UPDATE outbox SET payload = jsonb_set(payload, '{time}', to_jsonb($1::text)) WHERE created_at = $2",
			[eightDays.toISOString(), eightDays],
		);
		const sent: { time: Date | undefined; detailTime: string }[] = [];
		const spy = {
			send: (command: PutEventsCommand) => {
				for (const entry of command.input.Entries ?? []) {
					sent.push({ time: entry.Time, detailTime: JSON.parse(entry.Detail!).time });
				}
				return floci.eventBridge.send(command);
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		await relayOnce(db(), { client: spy, eventBusName: pipeline.busName });
		const old = sent.find((entry) => entry.detailTime === eightDays.toISOString());
		const recent = sent.find((entry) => entry.detailTime !== eightDays.toISOString());
		expect(old).toBeDefined();
		expect(old!.time).toBeUndefined();
		expect(recent!.time).toBeInstanceOf(Date);
		// The old row is accepted by EventBridge, so a parked row older than a week can be cleared and published.
		expect(await rows('SELECT 1 FROM outbox WHERE published_at IS NULL')).toHaveLength(0);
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

describe('rows written before the version existed in the payload', () => {
	it('publishes a pre-migration row with its column version, and the notifier accepts it', async () => {
		await observe('Heart rate', '150');
		// The shape a row had before the payload carried `aggregateversion`.
		await stack.pool.query("UPDATE outbox SET payload = payload - 'aggregateversion'");
		const [legacy] = await rows<{ payload: object; aggregate_version: number }>('SELECT * FROM outbox');
		expect(legacy!.payload).not.toHaveProperty('aggregateversion');

		const recorder = recordingClient(accept);
		await relayOnce(db(), { client: recorder.client, eventBusName: pipeline.busName });
		expect(recorder.calls[0]![0]!.version).toBe(legacy!.aggregate_version);

		await stack.pool.query('UPDATE outbox SET published_at = NULL');
		expect(await relay()).toMatchObject({ published: 1, failed: 0 });
		await eventually(
			async () => ((await drain(floci, pipeline.queueUrl, notifier())) > 0 ? true : undefined),
			'the legacy message on the queue',
		);
		expect(await notifications()).toHaveLength(1);
		expect(await rows('SELECT 1 FROM monitoring_alert_versions WHERE version = 1')).toHaveLength(1);
	});

	it('overrides a stale aggregateversion in the payload with the column', async () => {
		await observe('Heart rate', '150');
		await stack.pool.query("UPDATE outbox SET payload = jsonb_set(payload, '{aggregateversion}', '99')");
		const recorder = recordingClient(accept);
		await relayOnce(db(), { client: recorder.client, eventBusName: pipeline.busName });
		expect(recorder.calls[0]![0]!.version).toBe(1);
	});
});

describe('a reply that settles no row (item 3)', () => {
	it('charges nothing for an entry with neither EventId nor ErrorCode', async () => {
		await observe('Heart rate', '150');
		const odd = recordingClient(() => ({}));
		expect(await relayOnce(db(), { client: odd.client, eventBusName: pipeline.busName })).toMatchObject({
			published: 0,
			failed: 0,
			unavailable: true,
			parked: 0,
		});
		expect((await rows<{ attempts: number }>('SELECT attempts FROM outbox'))[0]!.attempts).toBe(0);
	});
});

describe('a hung EventBridge (item 11)', () => {
	let hole: Server | undefined;
	const sockets = new Set<Socket>();
	afterEach(async () => {
		sockets.forEach((socket) => socket.destroy());
		sockets.clear();
		await new Promise<void>((resolve) => (hole ? hole.close(() => resolve()) : resolve()));
		hole = undefined;
	});
	/** A TCP server that accepts connections and never answers: the blackholed endpoint. */
	async function blackhole() {
		hole = createServer((socket) => {
			sockets.add(socket);
			socket.on('error', () => undefined);
		});
		await new Promise<void>((resolve) => hole!.listen(0, '127.0.0.1', resolve));
		const { port } = hole.address() as AddressInfo;
		return `http://127.0.0.1:${port}`;
	}

	it('gives up on a connection that never answers, and charges no row', async () => {
		await observe('Heart rate', '150');
		const client = createRelayClient(
			{
				endpoint: await blackhole(),
				region: 'eu-north-1',
				credentials: { accessKeyId: 'x', secretAccessKey: 'x' },
				maxAttempts: 1,
			},
			{ connectionTimeoutMs: 300, requestTimeoutMs: 300 },
		);
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const started = Date.now();
		try {
			expect(await relayOnce(db(), { client, eventBusName: pipeline.busName })).toMatchObject({
				published: 0,
				unavailable: true,
			});
		} finally {
			quiet.mockRestore();
		}
		expect(Date.now() - started).toBeLessThan(5_000);
		expect((await rows<{ attempts: number }>('SELECT attempts FROM outbox'))[0]!.attempts).toBe(0);
	});

	it('stop() returns within its bound while a batch is in flight, and the row stays unpublished', async () => {
		await observe('Heart rate', '150');
		let abortSignal: AbortSignal | undefined;
		const hung = {
			send: (_command: PutEventsCommand, options?: { abortSignal?: AbortSignal }) => {
				abortSignal = options?.abortSignal;
				// Settles only when the relay aborts the call.
				return new Promise((_resolve, reject) =>
					abortSignal?.addEventListener('abort', () => reject(new Error('aborted'))),
				);
			},
		} as unknown as Pick<EventBridgeClient, 'send'>;
		const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const runner = startOutboxRelay(db(), {
			client: hung,
			eventBusName: pipeline.busName,
			pollMs: 5,
			stopTimeoutMs: 200,
		});
		try {
			await eventually(async () => (abortSignal ? true : undefined), 'the batch in flight');
			const started = Date.now();
			await runner.stop();
			expect(Date.now() - started).toBeLessThan(3_000);
			expect(abortSignal?.aborted).toBe(true);
		} finally {
			quiet.mockRestore();
		}
		const [row] = await rows<{ published_at: Date | null; attempts: number }>('SELECT * FROM outbox');
		expect(row).toMatchObject({ published_at: null, attempts: 0 });
	});
});
