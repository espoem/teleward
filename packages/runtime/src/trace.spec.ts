import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parentContextOf, startConnectionSpan } from './trace.js';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT_ID = '00f067aa0ba902b7';
const TRACEPARENT = `00-${TRACE_ID}-${PARENT_ID}-01`;

describe('trace context from a client', () => {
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

	it('continues a valid traceparent', () => {
		expect(trace.getSpanContext(parentContextOf(TRACEPARENT))).toMatchObject({ traceId: TRACE_ID, spanId: PARENT_ID });
	});

	it.each([
		['undefined', undefined],
		['null', null],
		['empty', ''],
		['a version above 00 with an extra field', `01-${TRACE_ID}-${PARENT_ID}-01-0a0b`],
		['version ff', `ff-${TRACE_ID}-${PARENT_ID}-01`],
		['an all-zero trace id', `00-${'0'.repeat(32)}-${PARENT_ID}-01`],
		['an all-zero parent id', `00-${TRACE_ID}-${'0'.repeat(16)}-01`],
		['upper-case hex', TRACEPARENT.toUpperCase()],
		['a trailing newline', `${TRACEPARENT}\n`],
		['a number', 42],
		['an object', { traceparent: TRACEPARENT }],
	])('returns the root context for %s', (_name, value) => {
		expect(trace.getSpanContext(parentContextOf(value))).toBeUndefined();
	});

	it('starts a SERVER span in the offered trace, and a new trace for a hostile offer', () => {
		const child = startConnectionSpan('test', 'ws.upgrade', TRACEPARENT, { 'network.protocol.name': 'websocket' });
		const orphan = startConnectionSpan('test', 'ws.upgrade', 'x'.repeat(65_536));
		child.end();
		orphan.end();

		const [first, second] = exporter.getFinishedSpans();
		expect(first!.spanContext().traceId).toBe(TRACE_ID);
		expect(first!.parentSpanContext?.spanId).toBe(PARENT_ID);
		expect(first!.attributes).toEqual({ 'network.protocol.name': 'websocket' });
		expect(second!.spanContext().traceId).not.toBe(TRACE_ID);
		expect(second!.parentSpanContext).toBeUndefined();
	});

	it('is a child of the active span and links the client span when a span is active', () => {
		const http = trace.getTracer('test').startSpan('GET /events');
		const connection = context.with(trace.setSpan(context.active(), http), () =>
			startConnectionSpan('test', 'sse.stream', TRACEPARENT),
		);
		connection.end();
		http.end();

		const span = exporter.getFinishedSpans().find((candidate) => candidate.name === 'sse.stream');
		expect(span!.spanContext().traceId).toBe(http.spanContext().traceId);
		expect(span!.parentSpanContext?.spanId).toBe(http.spanContext().spanId);
		expect(span!.links.map((link) => link.context.spanId)).toEqual([PARENT_ID]);
	});

	it('links nothing when the active span has no valid client traceparent', () => {
		const http = trace.getTracer('test').startSpan('GET /events');
		const connection = context.with(trace.setSpan(context.active(), http), () =>
			startConnectionSpan('test', 'sse.stream', 'garbage'),
		);
		connection.end();
		http.end();

		const span = exporter.getFinishedSpans().find((candidate) => candidate.name === 'sse.stream');
		expect(span!.links).toEqual([]);
	});
});
