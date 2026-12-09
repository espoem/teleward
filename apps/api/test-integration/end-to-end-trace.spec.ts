import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { context, propagation, SpanKind, trace } from '@opentelemetry/api';
import { createAlertNotifier } from '../../functions/src/alert-notifier/handler.js';
import { createDatabase } from '../src/infrastructure/persistence/database.js';
import { relayOnce } from '../src/infrastructure/messaging/outbox-relay.js';
import type { ClinicalStack } from './support/clinical-stack.js';
import { observationBody } from './support/observation-body.js';
import {
	drain,
	eventually,
	provisionAlertPipeline,
	startFloci,
	type AlertPipeline,
	type Floci,
} from './support/floci.js';
import { startOtlpReceiver, type OtlpReceiver, type ReceivedSpan } from './support/otlp-receiver.js';

// One trace from the clinician's click to the notification, on local stand-ins: PostgreSQL, floci (EventBridge and
// SQS), the real api server, relay and notifier handler. The api's own telemetry bootstrap (src/telemetry.ts) runs
// against a local OTLP receiver, so the spans are the ones production exports. The browser half is a span made by
// this test; the real browser is covered by the web-e2e trace spec.

const ACKNOWLEDGE_HASH = createHash('sha256')
	.update(readFileSync(new URL('../../web/app/graphql/acknowledge-alert.graphql', import.meta.url), 'utf8'))
	.digest('hex');

let receiver: OtlpReceiver;
let stack: ClinicalStack;
let floci: Floci;
let pipeline: AlertPipeline;
let clinician: string;

beforeAll(async () => {
	receiver = await startOtlpReceiver();
	process.env['OTEL_EXPORTER_OTLP_ENDPOINT'] = receiver.endpoint;
	process.env['OTEL_BSP_SCHEDULE_DELAY'] = '100';
	// The api's preload comes first, as in `node --import ./dist/telemetry.js dist/main.js`: an instrumentation
	// patches a module only if it is registered before the module loads.
	await import('../src/telemetry.js');
	const { startClinicalStack, CLINICIAN } = await import('./support/clinical-stack.js');
	[stack, floci] = await Promise.all([startClinicalStack(), startFloci()]);
	pipeline = await provisionAlertPipeline(floci);
	clinician = await stack.token(CLINICIAN);
}, 180_000);

afterAll(async () => {
	process.emit('teleward:drained' as never);
	await Promise.all([stack?.stop(), floci?.stop()]);
	await receiver?.stop();
});

const rows = async <T = Record<string, unknown>>(query: string) => (await stack.pool.query(query)).rows as T[];
const spansOf = (traceId: string): ReceivedSpan[] => receiver.spans().filter((span) => span.traceId === traceId);

/** The span ids above `span`, nearest first, among the spans of one trace. */
function ancestorsOf(span: ReceivedSpan, spans: ReceivedSpan[]): string[] {
	const byId = new Map(spans.map((s) => [s.spanId, s]));
	const chain: string[] = [];
	for (let parent = span.parentSpanId; parent && byId.has(parent); parent = byId.get(parent)!.parentSpanId) {
		chain.push(parent);
	}
	return chain;
}

async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
	return fetch(`${stack.base}${path}`, {
		method: 'POST',
		headers: { authorization: `Bearer ${clinician}`, 'content-type': 'application/fhir+json', ...headers },
		body: JSON.stringify(body),
	});
}

describe('one trace from the click to the notification', () => {
	it('keeps one trace id across the browser, api, outbox, EventBridge, SQS and the notifier', async () => {
		const patient = (await (
			await postJson('/fhir/Patient', {
				resourceType: 'Patient',
				name: [{ text: 'Trace Patient' }],
				birthDate: '1970-01-01',
			})
		).json()) as { id: string };
		const created = await postJson('/fhir/Observation', observationBody(patient.id, 'SpO2', '80'));
		// The answer's body names the cause of a failure, which a bare status code in CI does not.
		expect({ status: created.status, body: created.status === 201 ? undefined : await created.text() }).toEqual({
			status: 201,
			body: undefined,
		});
		const { id: alertId } = (await rows<{ id: string }>('SELECT id FROM monitoring_alerts'))[0]!;
		const relay = () =>
			relayOnce(createDatabase(stack.pool), { client: floci.eventBridge, eventBusName: pipeline.busName });
		const notifier = createAlertNotifier(stack.pool, { info: () => undefined, error: () => undefined });
		const handler = (event: { Records: { messageId: string; body: string }[] }) =>
			notifier(event as Parameters<typeof notifier>[0]);
		const delivered = () =>
			eventually(async () => ((await drain(floci, pipeline.queueUrl, handler)) > 0 ? true : undefined), 'a delivery');
		// The raised event leaves first; this test follows the acknowledgement.
		await relay();
		await delivered();

		// The click: a root span, and the request carries its traceparent, as the browser's fetch instrumentation does.
		const click = trace.getTracer('browser-stand-in').startSpan('click acknowledge-alert', { kind: SpanKind.INTERNAL });
		const carrier: Record<string, string> = {};
		await context.with(trace.setSpan(context.active(), click), async () => {
			propagation.inject(context.active(), carrier);
			const response = await postJson(
				'/graphql',
				{ extensions: { persistedQuery: { version: 1, sha256Hash: ACKNOWLEDGE_HASH } }, variables: { id: alertId } },
				{ 'content-type': 'application/json', ...carrier },
			);
			expect({ status: response.status, body: response.status === 200 ? undefined : await response.text() }).toEqual({
				status: 200,
				body: undefined,
			});
		});
		click.end();
		const { traceId } = click.spanContext();

		// The api continued the trace: its server span carries the click's trace id.
		await eventually(
			async () => spansOf(traceId).find((s) => s.kind === SpanKind.SERVER && s.service === 'teleward-api'),
			'the api server span',
		);

		expect(await relay()).toMatchObject({ published: 1 });
		await delivered();
		await eventually(
			async () => (spansOf(traceId).some((s) => s.name === 'alert.notify') ? true : undefined),
			'the notifier span',
		);

		const spans = spansOf(traceId);
		const named = (name: string) => spans.find((s) => s.name === name)!;
		const publish = named('outbox.publish');
		const notify = named('alert.notify');
		const server = spans.find((s) => s.kind === SpanKind.SERVER && s.service === 'teleward-api')!;
		expect(publish).toMatchObject({ kind: SpanKind.PRODUCER, service: 'teleward-api' });
		expect(notify).toMatchObject({ kind: SpanKind.CONSUMER });
		// The chain, link by link: click -> api server span -> ... -> relay publish -> notifier.
		expect(server.parentSpanId).toBe(click.spanContext().spanId);
		expect(ancestorsOf(publish, spans)).toContain(server.spanId);
		expect(notify.parentSpanId).toBe(publish.spanId);
		// Nothing of this request started a trace of its own: the api's own spans (HTTP, Express, pg) share the id.
		expect(spans.filter((s) => s.service === 'teleward-api').length).toBeGreaterThan(2);
	}, 120_000);
});
