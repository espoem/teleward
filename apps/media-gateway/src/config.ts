import * as z from 'zod/mini';

const MAX_PING_INTERVAL_MS = 59_999;

const GatewayEnv = z.object({
	PORT: z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(65535)), 8090),
	/** Loopback by default. The gateway shows patient video, so exposing it is a deployment decision (ECS sets 0.0.0.0). */
	HOST: z.prefault(z.string().check(z.minLength(1)), '127.0.0.1'),
	/** Pre-shared secret a producer sends as `Authorization: Bearer <token>`. Long enough to resist guessing. */
	MEDIA_INGEST_TOKEN: z.string().check(z.minLength(32), z.maxLength(256)),
	/**
	 * The AWS ALB closes a connection that is idle for 60 s (docs/adr/0006), so the ping interval must stay under it.
	 * The default pings every 25 s, which survives one lost ping.
	 */
	MEDIA_PING_INTERVAL_MS: z.prefault(
		z.coerce.number().check(z.int(), z.minimum(10), z.maximum(MAX_PING_INTERVAL_MS)),
		25_000,
	),
	/** Concurrent viewers across all Streams. Beyond this the gateway answers 503 instead of queueing. */
	MEDIA_MAX_VIEWERS: z.prefault(z.coerce.number().check(z.int(), z.minimum(1)), 200),
	/** A viewer whose send buffer passes this is closed so it reconnects at the live edge, not seconds behind. */
	MEDIA_MAX_VIEWER_BUFFERED_BYTES: z.prefault(z.coerce.number().check(z.int(), z.minimum(1)), 8 * 1024 * 1024),
});

export interface GatewayConfig {
	port: number;
	host: string;
	ingestToken: string;
	pingIntervalMs: number;
	maxViewers: number;
	maxViewerBufferedBytes: number;
}

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
	const parsed = z.parse(GatewayEnv, env);
	return {
		port: parsed.PORT,
		host: parsed.HOST,
		ingestToken: parsed.MEDIA_INGEST_TOKEN,
		pingIntervalMs: parsed.MEDIA_PING_INTERVAL_MS,
		maxViewers: parsed.MEDIA_MAX_VIEWERS,
		maxViewerBufferedBytes: parsed.MEDIA_MAX_VIEWER_BUFFERED_BYTES,
	};
}
