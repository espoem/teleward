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

	// Flush spans only after main.ts has closed the HTTP server and the database pool:
	// main.ts emits 'teleward:drained' once server.close() and pool.end() complete, and this
	// module (a side-effect --import) listens for that event instead of owning signal handlers.
	process.on('teleward:drained', () => {
		sdk.shutdown().catch((error: unknown) => console.error('OpenTelemetry shutdown failed', error));
	});
}
