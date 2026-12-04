import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { SQSEvent } from 'aws-lambda';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parentContextOf } from '../telemetry.js';
import { createDirectoryConsumer, SERVICE_NAME } from './handler.js';
import { exampleEvent, withoutValue, withValue } from './fixtures.js';
import type { Queryable } from './store.js';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT_ID = '00f067aa0ba902b7';
const TRACEPARENT = `00-${TRACE_ID}-${PARENT_ID}-01`;

const database: Queryable = { query: async () => ({ rowCount: 1 }) } as unknown as Queryable;
const failingDatabase: Queryable = {
	query: async () => {
		throw new Error('connection refused');
	},
} as unknown as Queryable;
const quiet = { error: () => undefined };

const sqs = (body: unknown): SQSEvent =>
	({
		Records: [
			{
				messageId: 'm-1',
				body: JSON.stringify(body),
				eventSourceARN: 'arn:aws:sqs:eu-north-1:000000000000:teleward-directory',
			},
		],
	}) as SQSEvent;

const withTraceparent = (traceparent: unknown) => withValue('traceparent', traceparent);

describe('the directory consumer continues the trace of provider.upserted', () => {
	let exporter: InMemorySpanExporter;
	let provider: TracerProvider;

	beforeEach(() => {
		exporter = new InMemorySpanExporter();
		provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
		trace.setGlobalTracerProvider(provider);
		context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
		propagation.setGlobalPropagator(new W3CTraceContextPropagator());
	});
	afterEach(async () => {
		await provider.shutdown();
		trace.disable();
		context.disable();
		propagation.disable();
	});

	it('records a consumer span in the incoming trace, as a child of the incoming span', async () => {
		const result = await createDirectoryConsumer(database, quiet)(sqs(withTraceparent(TRACEPARENT)));

		expect(result).toEqual({ batchItemFailures: [] });
		const [span] = exporter.getFinishedSpans();
		expect(exporter.getFinishedSpans()).toHaveLength(1);
		expect(span!.name).toBe('provider.upsert');
		expect(span!.kind).toBe(4); // SpanKind.CONSUMER
		expect(span!.spanContext().traceId).toBe(TRACE_ID);
		expect(span!.parentSpanContext?.spanId).toBe(PARENT_ID);
		expect(span!.instrumentationScope.name).toBe(SERVICE_NAME);
		expect(span!.attributes).toMatchObject({
			'messaging.system': 'aws_sqs',
			'messaging.operation.type': 'process',
			'messaging.message.id': 'm-1',
			'messaging.destination.name': 'teleward-directory',
			'teleward.provider.outcome': 'applied',
		});
	});

	it('marks the span as failed and reports the record when the write fails', async () => {
		const result = await createDirectoryConsumer(failingDatabase, quiet)(sqs(withTraceparent(TRACEPARENT)));

		expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'm-1' }]);
		const [span] = exporter.getFinishedSpans();
		expect(span!.status).toEqual({ code: 2, message: 'Error' });
	});

	it('starts a trace of its own for an event with no traceparent', async () => {
		await createDirectoryConsumer(database, quiet)(sqs(withTraceparent(null)));

		const [span] = exporter.getFinishedSpans();
		expect(span!.parentSpanContext).toBeUndefined();
		expect(span!.spanContext().traceId).not.toBe(TRACE_ID);
	});

	it('starts a trace of its own when no propagator is registered', async () => {
		propagation.disable();
		const result = await createDirectoryConsumer(database, quiet)(sqs(withTraceparent(TRACEPARENT)));

		expect(result).toEqual({ batchItemFailures: [] });
		const [span] = exporter.getFinishedSpans();
		expect(span!.parentSpanContext).toBeUndefined();
		expect(span!.spanContext().traceId).not.toBe(TRACE_ID);
	});

	// W3C: a parser accepts a version above 00 and ignores the fields it does not know. This arm of `parentContextOf` is
	// defensive only: the published schema allows exactly four fields, so the consumer never sees these (next table).
	const higherVersions: [string, string][] = [
		['version 01 with an extra field', `01-${TRACE_ID}-${PARENT_ID}-01-0a0b`],
		['version 01 with an empty extra field', `01-${TRACE_ID}-${PARENT_ID}-01-`],
	];

	it.each(higherVersions)('parentContextOf continues the trace for %s', (_name, value) => {
		expect(trace.getSpanContext(parentContextOf(value))?.traceId).toBe(TRACE_ID);
	});

	// Hostile or malformed values. The published schema rejects every one of them (the pattern is exactly four lower-case
	// hex fields), so the consumer reports the record in batchItemFailures for redelivery and the dead-letter queue, and
	// no span exists. `parentContextOf` never throws and starts a new root for each, higher-version rows aside.
	const hostile: [string, unknown][] = [
		...higherVersions,
		['empty string', ''],
		['whitespace only', '   '],
		['version 00 with an extra field', `00-${TRACE_ID}-${PARENT_ID}-01-extra`],
		['version 01 with a non-hex extra field', `01-${TRACE_ID}-${PARENT_ID}-01-xyz`],
		['version ff', `ff-${TRACE_ID}-${PARENT_ID}-01`],
		['all-zero trace id', `00-${'0'.repeat(32)}-${PARENT_ID}-01`],
		['all-zero parent id', `00-${TRACE_ID}-${'0'.repeat(16)}-01`],
		['upper-case hex', `00-${TRACE_ID.toUpperCase()}-${PARENT_ID}-01`],
		['trailing newline', `${TRACEPARENT}\n`],
		['control character', `00-${TRACE_ID}-${PARENT_ID}-0\x01`],
		['C1 control', `00-${TRACE_ID}-${PARENT_ID}\x85-01`],
		['DEL', `00\x7f-${TRACE_ID}-${PARENT_ID}-01`],
		['short trace id', `00-${TRACE_ID.slice(1)}-${PARENT_ID}-01`],
		['long trace id', `00-${TRACE_ID}0-${PARENT_ID}-01`],
		['missing flags', `00-${TRACE_ID}-${PARENT_ID}`],
		['not hex', `00-${'g'.repeat(32)}-${PARENT_ID}-01`],
		['65536 characters', 'a'.repeat(65_536)],
		['a number', 42],
		['an object', { traceparent: TRACEPARENT }],
		['an array', [TRACEPARENT]],
	];

	// Those the contract rejects as a higher version continue the trace in `parentContextOf` alone (table above).
	const rootRows = hostile.filter(([name]) => !higherVersions.some(([higher]) => higher === name));

	it.each(rootRows)('parentContextOf starts a new root for %s', (_name, value) => {
		expect(trace.getSpanContext(parentContextOf(value as string))).toBeUndefined();
	});

	it.each(hostile)('the consumer reports %s and records no span', async (_name, value) => {
		const result = await createDirectoryConsumer(database, quiet)(sqs(withTraceparent(value)));

		expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'm-1' }]);
		expect(exporter.getFinishedSpans()).toHaveLength(0);
	});

	it('starts a trace of its own for an event without the traceparent field', async () => {
		const result = await createDirectoryConsumer(database, quiet)(sqs(withoutValue('traceparent')));

		expect(result.batchItemFailures).toEqual([]);
		const [span] = exporter.getFinishedSpans();
		expect(exporter.getFinishedSpans()).toHaveLength(1);
		expect(span!.parentSpanContext).toBeUndefined();
	});

	it('keeps the example event valid for a fresh copy', () => {
		expect(exampleEvent().traceparent).toBe(TRACEPARENT);
	});
});
