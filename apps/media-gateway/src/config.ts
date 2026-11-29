import * as z from 'zod/mini';

const MAX_PING_INTERVAL_MS = 59_999;

/** A host name or IP literal: no whitespace, no control characters, no URL syntax. */
const HOST_PATTERN = /^[A-Za-z0-9.:-]{1,253}$/;
/** 32 to 256 visible ASCII characters, so the secret survives an `Authorization` header unchanged. */
const INGEST_TOKEN_PATTERN = /^[\x21-\x7e]{32,256}$/;

const GatewayEnv = z.object({
	PORT: z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(65535)), 8090),
	/** Loopback by default. The gateway shows patient video, so exposing it is a deployment decision (ECS sets 0.0.0.0). */
	HOST: z.prefault(z.string().check(z.regex(HOST_PATTERN)), '127.0.0.1'),
	/** Pre-shared secret a producer sends as `Authorization: Bearer <token>`. Long enough to resist guessing. */
	MEDIA_INGEST_TOKEN: z.string().check(z.regex(INGEST_TOKEN_PATTERN)),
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
	/** Upgrade attempts one client address may make per minute, counted before any token is verified. */
	MEDIA_UPGRADES_PER_MINUTE: z.prefault(z.coerce.number().check(z.int(), z.minimum(1)), 120),
	/** Reverse proxies in front of the gateway (the ALB is 1). 0 trusts no `X-Forwarded-For` and uses the socket address. */
	MEDIA_TRUST_PROXY: z.prefault(z.coerce.number().check(z.int(), z.minimum(0), z.maximum(8)), 0),
});

export interface GatewayConfig {
	port: number;
	host: string;
	ingestToken: string;
	pingIntervalMs: number;
	maxViewers: number;
	maxViewerBufferedBytes: number;
	upgradesPerMinute: number;
	trustProxyHops: number;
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
		upgradesPerMinute: parsed.MEDIA_UPGRADES_PER_MINUTE,
		trustProxyHops: parsed.MEDIA_TRUST_PROXY,
	};
}

/**
 * A warning for a deployment that probably forgot `MEDIA_TRUST_PROXY`. Behind the ALB every upgrade arrives from the
 * balancer's address, so with 0 trusted proxies all clients share one rate-limit budget.
 */
export function configWarnings(config: GatewayConfig, env: NodeJS.ProcessEnv = process.env): string[] {
	return env.NODE_ENV === 'production' && config.trustProxyHops === 0
		? ['MEDIA_TRUST_PROXY is 0 in production: behind the ALB set it to 1, or all clients share one upgrade rate limit']
		: [];
}
