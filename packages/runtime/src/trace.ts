import {
	propagation,
	ROOT_CONTEXT,
	SpanKind,
	trace,
	type Attributes,
	type Context,
	type Span,
} from '@opentelemetry/api';
import { Traceparent } from '@teleward/monitoring-protocol';

/**
 * The context a span continues: a `traceparent` read with the propagator, after a strict shape check
 * (`Traceparent`, the one schema for a CloudEvent, a WebSocket handshake and an SSE request). A missing, malformed or
 * hostile value (an unknown version, an all-zero id, trailing text, a non-string) yields the root context, so the span
 * starts a trace of its own. It never throws.
 */
export function parentContextOf(traceparent: unknown): Context {
	if (!Traceparent.safeParse(traceparent).success) return ROOT_CONTEXT;
	try {
		return propagation.extract(ROOT_CONTEXT, { traceparent });
	} catch {
		return ROOT_CONTEXT;
	}
}

/**
 * Starts the SERVER span of a connection a client opened with a `traceparent` (a WebSocket handshake or an SSE
 * request), as a child of the client's span. The caller ends it when the connection ends. Without an SDK the span is
 * not recorded and costs nothing.
 */
export function startConnectionSpan(
	tracerName: string,
	spanName: string,
	traceparent: unknown,
	attributes: Attributes = {},
): Span {
	return trace
		.getTracer(tracerName)
		.startSpan(spanName, { kind: SpanKind.SERVER, attributes }, parentContextOf(traceparent));
}
