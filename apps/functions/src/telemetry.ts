import { context, propagation, ROOT_CONTEXT, trace, type Context } from '@opentelemetry/api';
import * as z from 'zod/mini';
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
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
 * The OpenTelemetry bootstrap of a Lambda (docs/adr/0013): a tracer provider that exports over OTLP/HTTP to
 * `OTEL_EXPORTER_OTLP_ENDPOINT`, the W3C propagator and an async context manager, so a consumer span continues the
 * trace of the CloudEvent. `serviceName` is the `service.name` of the exported spans. With no endpoint set nothing is
 * registered and the API's no-op tracer stays in place.
 */
export function initTelemetry(
	serviceName: string,
	env: Record<string, string | undefined> = process.env,
): FunctionTelemetry {
	const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT;
	if (!endpoint) return NO_TELEMETRY;
	const provider = new TracerProvider({
		resource: resourceFromAttributes({ 'service.name': serviceName }),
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

/**
 * The W3C shape, anchored (`$` without the `m` flag matches only at the end, so a trailing newline fails: the
 * propagator's own pattern accepts one). Version 00 has exactly four fields. A higher version may append fields, which
 * the propagator ignores, so they are allowed; `ff` is invalid by the spec. That higher-version arm is defensive only:
 * both published schemas (proxyloom's `provider.upserted` and the monitoring protocol) allow exactly four fields, so
 * an event with an extra field is rejected before it reaches here. Widening them is the contract owner's decision.
 */
const Traceparent = z
	.string()
	.check(
		z.regex(
			/^(?:00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}|(?!00|ff)[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}(?:-[0-9a-f-]*)?)$/,
		),
	);

/**
 * The context a consumer span continues: the CloudEvent's `traceparent`, read with the propagator and never parsed by
 * hand after a strict shape check. A missing, malformed or hostile value (an unknown version, an all-zero id, trailing text) yields the root
 * context, so the span starts a trace of its own. It never throws.
 */
export function parentContextOf(traceparent: string | null | undefined): Context {
	if (!z.safeParse(Traceparent, traceparent).success) return ROOT_CONTEXT;
	try {
		return propagation.extract(ROOT_CONTEXT, { traceparent });
	} catch {
		return ROOT_CONTEXT;
	}
}

/**
 * The Lambda entry point around a consumer: the spans of the invocation are flushed before it returns, because the
 * execution environment is frozen afterwards and a batch exporter would never send them. A failed flush is logged by
 * name and never replaces the result of the consumer.
 */
export function createLambdaHandler(
	consume: (event: SQSEvent) => Promise<SQSBatchResponse>,
	telemetry: Pick<FunctionTelemetry, 'flush'>,
	label: string,
) {
	return async function lambdaHandler(event: SQSEvent): Promise<SQSBatchResponse> {
		try {
			return await consume(event);
		} finally {
			await telemetry.flush().catch((error: unknown) => {
				console.error(`${label} telemetry flush failed:`, error instanceof Error ? error.name : 'unknown');
			});
		}
	};
}
