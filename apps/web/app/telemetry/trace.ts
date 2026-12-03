import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';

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
