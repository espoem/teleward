import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { TRACEPARENT_SUBPROTOCOL_PREFIX } from '@teleward/media-protocol';

const TRACER_NAME = 'teleward-web';

/**
 * Runs `run` inside a span that names a user action, such as a click. The span is the root of the action's trace: a
 * `fetch` that `run` starts in its first synchronous step becomes its child, and the api continues the trace from the
 * `traceparent` header (see `persistedRequest`, which keeps the active context across its own await). Without the RUM
 * SDK (tests, a page that is not sampled) the span is not recorded and `run` runs unchanged.
 */
export function withActionSpan<T>(name: string, run: () => Promise<T>): Promise<T> {
	return trace.getTracer(TRACER_NAME).startActiveSpan(name, { kind: SpanKind.INTERNAL }, async (span) => {
		try {
			return await run();
		} catch (error) {
			span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.name : 'unknown' });
			throw error;
		} finally {
			span.end();
		}
	});
}

export interface ConnectionTrace {
	/** The WebSocket subprotocols that carry the trace to the gateway: empty when no SDK is recording. */
	subprotocols: string[];
	/** Ends the span of the connection. Safe to call more than once. */
	end(): void;
}

/**
 * Starts the CLIENT span of one WebSocket connection (a browser WebSocket cannot set headers, so the W3C `traceparent`
 * travels as a subprotocol next to the bearer token, as `teleward.traceparent.<value>`). The gateway continues the
 * trace from it. The caller ends the span when the socket closes. Without the RUM SDK the span is not recorded and
 * `subprotocols` is empty, so the connection is the same as before.
 */
export function startConnectionTrace(name: string): ConnectionTrace {
	const span = trace.getTracer(TRACER_NAME).startSpan(name, { kind: SpanKind.CLIENT });
	const carrier: Record<string, string> = {};
	propagation.inject(trace.setSpan(context.active(), span), carrier);
	const traceparent = carrier['traceparent'];
	let ended = false;
	return {
		subprotocols: traceparent ? [`${TRACEPARENT_SUBPROTOCOL_PREFIX}${traceparent}`] : [],
		end() {
			if (ended) return;
			ended = true;
			span.end();
		},
	};
}
