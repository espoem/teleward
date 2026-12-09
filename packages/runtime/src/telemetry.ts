import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { otlpTracesUrl } from './otlp.js';

type Instrumentations = NonNullable<ConstructorParameters<typeof NodeSDK>[0]>['instrumentations'];

/**
 * Starts the OpenTelemetry SDK of a Node service, as a side-effect `--import` preload. Without
 * `OTEL_EXPORTER_OTLP_ENDPOINT` nothing starts. The service passes the instrumentations it needs (they are its own
 * dependencies, and they must be created before the modules they patch are loaded).
 *
 * Spans are flushed only after main.ts has closed its servers: main.ts emits `teleward:drained` once the sockets, the
 * server and any pool are closed, and this module listens for that event instead of owning signal handlers.
 */
export function startNodeTelemetry(
	serviceName: string,
	instrumentations: Instrumentations,
	env: NodeJS.ProcessEnv = process.env,
): void {
	const endpoint = env['OTEL_EXPORTER_OTLP_ENDPOINT'];
	if (!endpoint) return;
	const sdk = new NodeSDK({
		serviceName,
		traceExporter: new OTLPTraceExporter({ url: otlpTracesUrl(endpoint) }),
		instrumentations,
	});
	sdk.start();
	process.on('teleward:drained', () => {
		sdk.shutdown().catch((error: unknown) => console.error('OpenTelemetry shutdown failed', error));
	});
}
