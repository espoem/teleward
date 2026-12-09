import { context, propagation, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
	InMemorySpanExporter,
	SimpleSpanProcessor,
	StackContextManager,
	TracerProvider,
} from '@opentelemetry/sdk-trace';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { persistedRequest } from '~/graphql/persisted';
import { Traceparent } from '@teleward/monitoring-protocol';
import { startConnectionTrace, withActionSpan } from './trace';

describe('withActionSpan', () => {
	let exporter: InMemorySpanExporter;

	beforeEach(() => {
		exporter = new InMemorySpanExporter();
		trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
		context.setGlobalContextManager(new StackContextManager());
	});

	afterEach(() => {
		trace.disable();
		context.disable();
		vi.unstubAllGlobals();
	});

	it('runs the action unchanged when no SDK is registered', async () => {
		trace.disable();
		await expect(withActionSpan('click x', async () => 42)).resolves.toBe(42);
	});

	it('records the action as one span, ended when the action settles', async () => {
		await withActionSpan('click acknowledge-alert', async () => 'done');
		expect(exporter.getFinishedSpans().map((span) => span.name)).toEqual(['click acknowledge-alert']);
	});

	it('marks the span as failed and rethrows, without the error text', async () => {
		await expect(
			withActionSpan('click acknowledge-alert', async () => {
				throw new Error('token abc.def.ghi rejected');
			}),
		).rejects.toThrow('token abc.def.ghi rejected');
		const [span] = exporter.getFinishedSpans();
		expect(span!.status).toEqual({ code: 2, message: 'Error' });
		expect(JSON.stringify({ status: span!.status, attributes: span!.attributes, events: span!.events })).not.toContain(
			'abc.def.ghi',
		);
	});

	it('is the active span when a persisted request calls fetch, although the request awaits its hash first', async () => {
		let activeAtFetch: string | undefined;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				activeAtFetch = trace.getActiveSpan()?.spanContext().spanId;
				return new Response('{"data":{}}', { status: 200 });
			}),
		);
		let actionSpanId: string | undefined;
		await withActionSpan('click acknowledge-alert', () => {
			actionSpanId = trace.getActiveSpan()?.spanContext().spanId;
			return persistedRequest('', 'token', 'mutation { x }', {});
		});
		expect(actionSpanId).toMatch(/^[0-9a-f]{16}$/);
		expect(activeAtFetch).toBe(actionSpanId);
	});
});

describe('startConnectionTrace', () => {
	let exporter: InMemorySpanExporter;

	beforeEach(() => {
		exporter = new InMemorySpanExporter();
		trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }));
		context.setGlobalContextManager(new StackContextManager());
		propagation.setGlobalPropagator(new W3CTraceContextPropagator());
	});

	afterEach(() => {
		trace.disable();
		context.disable();
		propagation.disable();
	});

	it('offers the span of the connection as a valid traceparent subprotocol, and ends it once', () => {
		const connection = startConnectionTrace('stream.viewer');
		const [offer] = connection.subprotocols;

		expect(connection.subprotocols).toHaveLength(1);
		const traceparent = offer!.slice('teleward.traceparent.'.length);
		expect(Traceparent.safeParse(traceparent).success).toBe(true);
		connection.end();
		connection.end();
		const [span, ...rest] = exporter.getFinishedSpans();
		expect(rest).toHaveLength(0);
		expect(traceparent.split('-')[1]).toBe(span!.spanContext().traceId);
		expect(traceparent.split('-')[2]).toBe(span!.spanContext().spanId);
	});

	it('is a child of the active action span, so one trace spans the click and the socket', async () => {
		let socketTrace: string | undefined;
		await withActionSpan('click watch', async () => {
			socketTrace = startConnectionTrace('stream.viewer').subprotocols[0]?.split('-')[1];
		});
		const [action] = exporter.getFinishedSpans();
		expect(socketTrace).toBe(action!.spanContext().traceId);
	});

	it('offers nothing when no SDK is registered', () => {
		trace.disable();
		propagation.disable();
		expect(startConnectionTrace('stream.viewer').subprotocols).toEqual([]);
	});
});
