import { once } from 'node:events';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import {
	BEARER_SUBPROTOCOL_PREFIX,
	streamPath,
	TRACEPARENT_SUBPROTOCOL_PREFIX,
	VIEWER_SUBPROTOCOL,
} from '@teleward/media-protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { rejectedUpgrade, startGateway, type Harness } from '../test-support/harness.js';
import { traceparentOf } from './credentials.js';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT_ID = '00f067aa0ba902b7';
const TRACEPARENT = `00-${TRACE_ID}-${PARENT_ID}-01`;

describe('a WebSocket upgrade continues the trace of the browser', () => {
	let exporter: InMemorySpanExporter;
	let provider: TracerProvider;
	let harness: Harness;

	beforeEach(async () => {
		exporter = new InMemorySpanExporter();
		provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
		trace.setGlobalTracerProvider(provider);
		context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
		propagation.setGlobalPropagator(new W3CTraceContextPropagator());
		harness = await startGateway();
	});
	afterEach(async () => {
		await harness.close();
		await provider.shutdown();
		trace.disable();
		context.disable();
		propagation.disable();
	});

	/** Opens a viewer socket offering `extra` protocols, closes it, and returns the span the gateway recorded. */
	async function watch(...extra: string[]) {
		const token = await harness.token();
		const socket = new WebSocket(`${harness.url}${streamPath('viewer', 'bed-1')}`, [
			VIEWER_SUBPROTOCOL,
			`${BEARER_SUBPROTOCOL_PREFIX}${token}`,
			...extra,
		]);
		await once(socket, 'open');
		socket.close();
		await once(socket, 'close');
		// The span ends when the server side of the socket closes, which can follow the client's close event.
		const deadline = Date.now() + 2000;
		while (exporter.getFinishedSpans().length === 0 && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		return exporter.getFinishedSpans();
	}

	it('records a span in the offered trace, as a child of the offered span', async () => {
		const [span, ...rest] = await watch(`${TRACEPARENT_SUBPROTOCOL_PREFIX}${TRACEPARENT}`);

		expect(rest).toHaveLength(0);
		expect(span!.name).toBe('ws.upgrade');
		expect(span!.spanContext().traceId).toBe(TRACE_ID);
		expect(span!.parentSpanContext?.spanId).toBe(PARENT_ID);
	});

	it.each([
		['no traceparent', undefined],
		['a malformed traceparent', `${TRACEPARENT_SUBPROTOCOL_PREFIX}not-a-traceparent`],
		['an all-zero trace id', `${TRACEPARENT_SUBPROTOCOL_PREFIX}00-${'0'.repeat(32)}-${PARENT_ID}-01`],
		['an upper-case traceparent', `${TRACEPARENT_SUBPROTOCOL_PREFIX}${TRACEPARENT.toUpperCase()}`],
	])('starts a trace of its own for %s', async (_name, offer) => {
		const [span] = await watch(...(offer === undefined ? [] : [offer]));

		expect(span!.spanContext().traceId).not.toBe(TRACE_ID);
		expect(span!.parentSpanContext).toBeUndefined();
	});

	it('keeps one trace id from a client span through the gateway, as the browser offers it', async () => {
		const client = trace.getTracer('browser').startSpan('stream.viewer');
		const carrier: Record<string, string> = {};
		propagation.inject(trace.setSpan(context.active(), client), carrier);

		const [span] = await watch(`${TRACEPARENT_SUBPROTOCOL_PREFIX}${carrier['traceparent']}`);

		expect(span!.spanContext().traceId).toBe(client.spanContext().traceId);
		expect(span!.parentSpanContext?.spanId).toBe(client.spanContext().spanId);
	});

	it('starts no span for an upgrade the per-client limiter refuses', async () => {
		const limited = await startGateway({ upgradesPerMinute: 1 });
		try {
			const offer = `${TRACEPARENT_SUBPROTOCOL_PREFIX}${TRACEPARENT}`;
			const url = `${limited.url}${streamPath('viewer', 'bed-1')}`;
			await rejectedUpgrade(url, [VIEWER_SUBPROTOCOL, offer]);
			const refused = await rejectedUpgrade(url, [VIEWER_SUBPROTOCOL, offer]);
			await new Promise((resolve) => setTimeout(resolve, 100));

			expect(refused.status).toBe(429);
			// Only the first attempt (refused for its missing token) started a span.
			expect(exporter.getFinishedSpans()).toHaveLength(1);
		} finally {
			await limited.close();
		}
	});

	it('ignores a second traceparent offer rather than choosing one', () => {
		const request = {
			headers: {
				'sec-websocket-protocol': `${VIEWER_SUBPROTOCOL}, ${TRACEPARENT_SUBPROTOCOL_PREFIX}${TRACEPARENT}, ${TRACEPARENT_SUBPROTOCOL_PREFIX}${TRACEPARENT}`,
			},
		};
		expect(traceparentOf(request as never)).toBeUndefined();
	});
});
