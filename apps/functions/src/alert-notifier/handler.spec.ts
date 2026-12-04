import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import type { SQSEvent } from 'aws-lambda';
import { createAlertNotifier, type Queryable } from './handler.js';
import { createLambdaHandler, initTelemetry, type FunctionTelemetry } from '../telemetry.js';

interface ExportedSpan {
	traceId: string;
	parentSpanId?: string;
	name: string;
	kind: number;
	attributes: { key: string; value: Record<string, unknown> }[];
}

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const PARENT_ID = 'b7ad6b7169203331';
const OTLP_CONSUMER = 5;

const event = {
	specversion: '1.0',
	id: '0198b9a0-0000-7000-8000-0000000000aa',
	source: '/teleward/monitoring',
	type: 'monitoring.alert.acknowledged',
	time: '2026-11-30T08:00:00.000Z',
	aggregateversion: 2,
	traceparent: `00-${TRACE_ID}-${PARENT_ID}-01`,
	data: {
		alertId: '0198b9a0-0000-7000-8000-000000000001',
		stationId: 'icu-1',
		acknowledgedBy: 'user-1',
		acknowledgedAt: '2026-11-30T08:00:00.000Z',
	},
};
const sqs = (body: unknown): SQSEvent => ({ Records: [{ messageId: 'm-1', body: JSON.stringify(body) }] }) as SQSEvent;
const database: Queryable = { query: async () => ({ rowCount: 1 }) } as unknown as Queryable;
const quiet = { info: () => undefined, error: () => undefined };

/** An OTLP/JSON receiver: what the collector would be. */
async function receiver() {
	const spans: ExportedSpan[] = [];
	const services: string[] = [];
	const server: Server = createServer(async (req, res) => {
		const body = JSON.parse((await buffer(req)).toString('utf8'));
		for (const resource of body.resourceSpans) {
			for (const attribute of resource.resource?.attributes ?? []) {
				if (attribute.key === 'service.name') services.push(attribute.value.stringValue);
			}
			for (const scope of resource.scopeSpans) spans.push(...scope.spans);
		}
		res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		spans,
		services,
		endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

describe('the notifier Lambda with its telemetry (F3)', () => {
	let telemetry: FunctionTelemetry | undefined;
	let collector: Awaited<ReturnType<typeof receiver>> | undefined;
	afterEach(async () => {
		await telemetry?.shutdown();
		await collector?.stop();
		telemetry = undefined;
		collector = undefined;
	});

	it('exports the alert.notify consumer span as a child of the CloudEvent traceparent before it returns', async () => {
		collector = await receiver();
		telemetry = initTelemetry('teleward-alert-notifier', { OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint });
		const handler = createLambdaHandler(createAlertNotifier(database, quiet), telemetry, 'alert notifier');

		await expect(handler(sqs(event))).resolves.toEqual({ batchItemFailures: [] });

		// No wait: the export has happened by the time the handler returned, which is what a frozen Lambda needs.
		const [span] = collector.spans;
		expect(collector.spans).toHaveLength(1);
		expect(span).toMatchObject({
			name: 'alert.notify',
			traceId: TRACE_ID,
			parentSpanId: PARENT_ID,
			kind: OTLP_CONSUMER,
		});
		expect(span!.attributes).toContainEqual({ key: 'teleward.notification.outcome', value: { stringValue: 'sent' } });
		expect(collector.services).toEqual(['teleward-alert-notifier']);
	});

	it('exports nothing and still works when no endpoint is configured', async () => {
		telemetry = initTelemetry('teleward-alert-notifier', {});
		const handler = createLambdaHandler(createAlertNotifier(database, quiet), telemetry, 'alert notifier');
		await expect(handler(sqs(event))).resolves.toEqual({ batchItemFailures: [] });
	});

	it('flushes even when the consumer throws', async () => {
		let flushed = 0;
		const handler = createLambdaHandler(
			async () => {
				throw new RangeError('boom');
			},
			{ flush: async () => void flushed++ },
			'alert notifier',
		);
		await expect(handler(sqs(event))).rejects.toThrow('boom');
		expect(flushed).toBe(1);
	});

	it('accepts the endpoint with or without the /v1/traces suffix', async () => {
		collector = await receiver();
		telemetry = initTelemetry('teleward-alert-notifier', {
			OTEL_EXPORTER_OTLP_ENDPOINT: `${collector.endpoint}/v1/traces`,
		});
		const handler = createLambdaHandler(createAlertNotifier(database, quiet), telemetry, 'alert notifier');
		await handler(sqs(event));
		expect(collector.spans).toHaveLength(1);
	});
});
