import { context, metrics, propagation, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPMetricExporter, AggregationTemporalityPreference } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader, type PushMetricExporter } from '@opentelemetry/sdk-metrics';
import {
	BatchSpanProcessor,
	ParentBasedSampler,
	AlwaysOnSampler,
	StackContextManager,
	TracerProvider,
	type SpanExporter,
} from '@opentelemetry/sdk-trace';
import { createVitalsRecorder } from './vitals-recorder';

export interface RumOptions {
	/** Same-origin path of the api's RUM endpoint (`/rum`): `/v1/traces` and `/v1/metrics` hang below it. */
	path: string;
	/** The React Router route id the page loaded on; it names the page in every Web Vital. */
	route: string;
	/** Share of page loads that start RUM (0 to 1). Below 1, a page decides once, at start. */
	sampleRate: number;
	random?: () => number;
	/** Test seam: replaces the OTLP exporters. */
	exporters?: { spans?: SpanExporter; metrics?: PushMetricExporter };
}

export interface RumHandle {
	/** Exports what is buffered and stops. */
	shutdown(): Promise<void>;
}

/** How often buffered metrics leave the page; a hidden page flushes at once, so a short visit still reports. */
const METRIC_EXPORT_INTERVAL_MS = 30_000;

/**
 * Starts the browser half of the telemetry: a tracer whose spans leave through the api, fetch instrumentation that
 * puts `traceparent` on same-origin requests only, and the Web Vitals histograms. Returns `undefined` when this page
 * load is not sampled. Call it once per page, from the client, after the page is interactive.
 */
export async function startRum(options: RumOptions): Promise<RumHandle | undefined> {
	if ((options.random ?? Math.random)() >= options.sampleRate) return undefined;

	const resource = resourceFromAttributes({ 'service.name': 'teleward-web' });
	const spanExporter = options.exporters?.spans ?? new OTLPTraceExporter({ url: `${options.path}/v1/traces` });
	const metricExporter =
		options.exporters?.metrics ??
		new OTLPMetricExporter({
			url: `${options.path}/v1/metrics`,
			temporalityPreference: AggregationTemporalityPreference.DELTA,
		});

	const tracerProvider = new TracerProvider({
		resource,
		// The page-level draw above is the sampling decision, so everything inside a sampled page is recorded.
		sampler: new ParentBasedSampler({ root: new AlwaysOnSampler() }),
		spanProcessors: [new BatchSpanProcessor({ exporter: spanExporter })],
	});
	const meterProvider = new MeterProvider({
		resource,
		readers: [
			new PeriodicExportingMetricReader({
				exporter: metricExporter,
				exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS,
			}),
		],
	});
	context.setGlobalContextManager(new StackContextManager());
	propagation.setGlobalPropagator(new W3CTraceContextPropagator());
	trace.setGlobalTracerProvider(tracerProvider);
	metrics.setGlobalMeterProvider(meterProvider);

	const unregister = registerInstrumentations({
		instrumentations: [
			new FetchInstrumentation({
				// The exports are not traced (that would trace the export of the trace, forever).
				ignoreUrls: [new RegExp(`${options.path}/v1/`)],
				// Empty: only same-origin requests (the api behind this origin) get a `traceparent`. A third party
				// never learns a trace id.
				propagateTraceHeaderCorsUrls: [],
			}),
		],
	});

	const record = createVitalsRecorder({
		meter: metrics.getMeter('teleward-web'),
		tracer: trace.getTracer('teleward-web'),
		route: options.route,
	});
	const { onCLS, onFCP, onINP, onLCP, onTTFB } = await import('web-vitals/attribution');
	for (const observe of [onCLS, onFCP, onINP, onLCP, onTTFB]) observe(record);

	const flush = () => {
		if (document.visibilityState === 'hidden') {
			void meterProvider.forceFlush();
			void tracerProvider.forceFlush();
		}
	};
	document.addEventListener('visibilitychange', flush);

	return {
		async shutdown() {
			document.removeEventListener('visibilitychange', flush);
			unregister();
			await Promise.all([meterProvider.shutdown(), tracerProvider.shutdown()]);
		},
	};
}
