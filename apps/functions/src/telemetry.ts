import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

export interface FunctionTelemetry {
	/** Sends the spans still buffered. A Lambda freezes after it returns, so the handler awaits this before it does. */
	flush(): Promise<void>;
	/** Unregisters the globals this module set. */
	shutdown(): Promise<void>;
}

const NO_TELEMETRY: FunctionTelemetry = { flush: async () => undefined, shutdown: async () => undefined };

/**
 * The OpenTelemetry bootstrap of the notifier Lambda (docs/adr/0013): a tracer provider that exports over OTLP/HTTP to
 * `OTEL_EXPORTER_OTLP_ENDPOINT`, the W3C propagator and an async context manager, so the `alert.notify` span continues
 * the trace of the CloudEvent. With no endpoint set nothing is registered and the API's no-op tracer stays in place.
 */
export function initTelemetry(env: Record<string, string | undefined> = process.env): FunctionTelemetry {
	const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT;
	if (!endpoint) return NO_TELEMETRY;
	const provider = new TracerProvider({
		resource: resourceFromAttributes({ 'service.name': 'teleward-alert-notifier' }),
		spanProcessors: [
			new BatchSpanProcessor({
				exporter: new OTLPTraceExporter({
					url: endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/$/, '')}/v1/traces`,
				}),
			}),
		],
	});
	const contextManager = new AsyncLocalStorageContextManager().enable();
	trace.setGlobalTracerProvider(provider);
	context.setGlobalContextManager(contextManager);
	propagation.setGlobalPropagator(new W3CTraceContextPropagator());
	return {
		flush: () => provider.forceFlush(),
		shutdown: async () => {
			await provider.shutdown();
			trace.disable();
			context.disable();
			propagation.disable();
		},
	};
}
