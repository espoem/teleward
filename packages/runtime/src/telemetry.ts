import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { AlwaysOnSampler, ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace';
import * as z from 'zod/mini';
import { otlpTracesUrl } from './otlp.js';

/** The share of remote parents that carry the sampled flag and are kept, 0 to 1. The default keeps them all. */
const RemoteParentRatio = z.prefault(z.coerce.number().check(z.minimum(0), z.maximum(1)), 1);

type Instrumentations = NonNullable<ConstructorParameters<typeof NodeSDK>[0]>['instrumentations'];

/**
 * Starts the OpenTelemetry SDK of a Node service, as a side-effect `--import` preload. Without
 * `OTEL_EXPORTER_OTLP_ENDPOINT` nothing starts. The service passes the instrumentations it needs (they are its own
 * dependencies, and they must be created before the modules they patch are loaded).
 *
 * The sampler is parent-based, but a remote parent's sampled flag does not force the decision: a client controls that
 * flag, so `OTEL_REMOTE_PARENT_SAMPLE_RATIO` (default 1, keep all) bounds how many of its traces are kept. A span with no
 * remote parent is always sampled.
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
		sampler: new ParentBasedSampler({
			root: new AlwaysOnSampler(),
			remoteParentSampled: new TraceIdRatioBasedSampler(
				z.parse(RemoteParentRatio, env['OTEL_REMOTE_PARENT_SAMPLE_RATIO']),
			),
		}),
		traceExporter: new OTLPTraceExporter({ url: otlpTracesUrl(endpoint) }),
		instrumentations,
	});
	sdk.start();
	process.on('teleward:drained', () => {
		sdk.shutdown().catch((error: unknown) => console.error('OpenTelemetry shutdown failed', error));
	});
}
