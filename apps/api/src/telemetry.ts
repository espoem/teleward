import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { NodeSDK } from '@opentelemetry/sdk-node';

const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

if (endpoint) {
	const sdk = new NodeSDK({
		serviceName: 'teleward-api',
		traceExporter: new OTLPTraceExporter({
			url: endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/$/, '')}/v1/traces`,
		}),
		instrumentations: [new HttpInstrumentation(), new ExpressInstrumentation(), new PgInstrumentation()],
	});

	sdk.start();

	// Flush spans on shutdown; main.ts closes the server and pool, and the process exits once idle.
	for (const signal of ['SIGTERM', 'SIGINT'] as const) {
		process.once(signal, () => {
			sdk.shutdown().catch((error: unknown) => console.error('OpenTelemetry shutdown failed', error));
		});
	}
}
