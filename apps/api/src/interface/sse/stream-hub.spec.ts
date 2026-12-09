import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStreamHub, type EventLog } from './stream-hub.js';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT_ID = '00f067aa0ba902b7';
const TRACEPARENT = `00-${TRACE_ID}-${PARENT_ID}-01`;

const emptyLog: EventLog = { latestSeq: async () => 0, eventsAfter: async () => [] };

describe('an SSE request continues the trace of the browser', () => {
	let exporter: InMemorySpanExporter;
	let provider: TracerProvider;
	let server: Server;
	let url: string;

	beforeEach(async () => {
		exporter = new InMemorySpanExporter();
		provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
		trace.setGlobalTracerProvider(provider);
		context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
		propagation.setGlobalPropagator(new W3CTraceContextPropagator());
		const hub = createStreamHub({ pollMs: 10 });
		const app = express();
		app.get('/events', (req, res) => {
			void hub.serve(req, res, { log: emptyLog, scope: 'icu-1', group: 'ward' });
		});
		server = app.listen(0, '127.0.0.1');
		await new Promise((resolve) => server.once('listening', resolve));
		url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`;
	});
	afterEach(async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
		await provider.shutdown();
		trace.disable();
		context.disable();
		propagation.disable();
	});

	/** Reads the first frame of the stream, drops the connection, and returns the finished spans. */
	async function open(headers: Record<string, string>) {
		const controller = new AbortController();
		const response = await fetch(url, { headers, signal: controller.signal });
		expect(response.status).toBe(200);
		await response.body!.getReader().read();
		controller.abort();
		const deadline = Date.now() + 2000;
		while (exporter.getFinishedSpans().length === 0 && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		return exporter.getFinishedSpans();
	}

	it('records a stream span in the trace of the request, as a child of the request span', async () => {
		const [span, ...rest] = await open({ traceparent: TRACEPARENT });

		expect(rest).toHaveLength(0);
		expect(span!.name).toBe('sse.stream');
		expect(span!.spanContext().traceId).toBe(TRACE_ID);
		expect(span!.parentSpanContext?.spanId).toBe(PARENT_ID);
		expect(span!.attributes).toEqual({ 'teleward.sse.group': 'ward', 'teleward.sse.resumed': false });
	});

	it('keeps one trace id from a client span through the api, as the fetch instrumentation sends it', async () => {
		const client = trace.getTracer('browser').startSpan('click watch');
		const headers: Record<string, string> = {};
		propagation.inject(trace.setSpan(context.active(), client), headers);

		const [span] = await open(headers);

		expect(span!.spanContext().traceId).toBe(client.spanContext().traceId);
		expect(span!.parentSpanContext?.spanId).toBe(client.spanContext().spanId);
	});

	it.each([
		['no traceparent', {}],
		['a malformed traceparent', { traceparent: 'not-a-traceparent' }],
		['an all-zero trace id', { traceparent: `00-${'0'.repeat(32)}-${PARENT_ID}-01` }],
		['version ff', { traceparent: `ff-${TRACE_ID}-${PARENT_ID}-01` }],
	])('starts a trace of its own for %s', async (_name, headers) => {
		const [span] = await open(headers);

		expect(span!.spanContext().traceId).not.toBe(TRACE_ID);
		expect(span!.parentSpanContext).toBeUndefined();
	});
});
