import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NodeSDK } from '@opentelemetry/sdk-node';

const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

if (endpoint) {
	const sdk = new NodeSDK({
		serviceName: 'teleward-media-gateway',
		traceExporter: new OTLPTraceExporter({
			url: endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/$/, '')}/v1/traces`,
		}),
		instrumentations: [new HttpInstrumentation()],
	});
	sdk.start();
	// main.ts emits 'teleward:drained' after the sockets and the server closed; flush the spans last.
	process.on('teleward:drained', () => {
		sdk.shutdown().catch((error: unknown) => console.error('OpenTelemetry shutdown failed', error));
	});
}
