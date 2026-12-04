import * as z from 'zod/mini';

const MAX_PING_INTERVAL_MS = 59_999;

/** A host name or IP literal: no whitespace, no control characters, no URL syntax. */
const HOST_PATTERN = /^[A-Za-z0-9.:-]{1,253}$/;
/** 32 to 256 visible ASCII characters, so the secret survives an `Authorization` header unchanged. */
const INGEST_TOKEN_PATTERN = /^[\x21-\x7e]{32,256}$/;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A single-label host such as `api`: a Kubernetes Service name in the gateway's own namespace. */
const SERVICE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * `https:` anywhere, or `http:` to the local machine. A caller's token must not cross a network in clear, so plain
 * http to a Service name is a second, explicit opt-in (`MEDIA_API_ALLOW_SERVICE_HTTP`, checked on the whole env).
 */
const ApiUrl = z.pipe(
	// No whitespace or control characters: the URL parser would quietly strip them from what was configured.
	z.string().check(z.regex(/^[\x21-\x7e]+$/)),
	z.url({ protocol: /^https?$/ }).check(
		z.refine((value) => {
			if (!URL.canParse(value)) return false;
			const url = new URL(value);
			return (
				url.username === '' &&
				url.password === '' &&
				(url.protocol === 'https:' || LOOPBACK_HOSTS.has(url.hostname) || SERVICE_NAME.test(url.hostname))
			);
		}, 'plain http:// is allowed to loopback and to a Service name only, and a URL carries no credentials'),
	),
);

const GatewayEnv = z
	.object({
		/** Lets `MEDIA_API_URL` be `http://<service>:<port>` inside a cluster whose NetworkPolicy keeps that hop private. */
		MEDIA_API_ALLOW_SERVICE_HTTP: z.prefault(z.stringbool(), 'false'),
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
		/**
		 * The api the gateway asks who may use a consultation's webcam Stream. The caller's own bearer token goes there, so
		 * it must stay on this machine or travel over TLS: `https:` anywhere, `http:` to loopback only.
		 */
		MEDIA_API_URL: z.prefault(ApiUrl, 'http://127.0.0.1:3000'),
		/** How long one ask of the api may take before the upgrade is answered 503. */
		MEDIA_API_TIMEOUT_MS: z.prefault(z.coerce.number().check(z.int(), z.minimum(100), z.maximum(30_000)), 3000),
		/** How often an open consultation socket asks the api again; the end of the Encounter closes the Stream within it. */
		MEDIA_CONSULTATION_CHECK_MS: z.prefault(z.coerce.number().check(z.int(), z.minimum(50), z.maximum(60_000)), 10_000),
		/** Open patient uploads across all consultations. Each one is a transcoder, so this bounds CPU and memory. */
		MEDIA_MAX_UPLOADS: z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(64)), 8),
		/** Largest single WebSocket message of an upload; a larger one closes the socket with 1009. */
		MEDIA_MAX_UPLOAD_CHUNK_BYTES: z.prefault(
			z.coerce.number().check(z.int(), z.minimum(1024), z.maximum(4 * 1024 * 1024)),
			256 * 1024,
		),
		/** Upload bitrate ceiling in kbit/s, averaged over five seconds. The browser is asked for about 1000. */
		MEDIA_MAX_UPLOAD_KBPS: z.prefault(z.coerce.number().check(z.int(), z.minimum(64), z.maximum(20_000)), 3000),
		/** A socket that sent fewer than twelve bytes (not enough to name a container) after this long is closed. */
		MEDIA_UPLOAD_FIRST_BYTES_MS: z.prefault(
			z.coerce.number().check(z.int(), z.minimum(100), z.maximum(120_000)),
			10_000,
		),
		/** A close waits this long for the client's close frame, then the socket is terminated. The transcoder stops at once. */
		MEDIA_UPLOAD_CLOSE_GRACE_MS: z.prefault(z.coerce.number().check(z.int(), z.minimum(100), z.maximum(30_000)), 2000),
		/** Fragments are one second of video each, so a real-time upload makes one a second; more than this is a fast input. */
		MEDIA_UPLOAD_MAX_FRAGMENTS_PER_SECOND: z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(25)), 3),
		/** One upload connection lives at most this long; the patient's client reconnects. A backstop beside the api check. */
		MEDIA_UPLOAD_MAX_SECONDS: z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(86_400)), 4 * 3600),
		/** On shutdown the gateway waits this long for the transcoders to be gone, then gives up and exits. */
		MEDIA_SHUTDOWN_TRANSCODER_MS: z.prefault(z.coerce.number().check(z.int(), z.minimum(100), z.maximum(60_000)), 5000),
		/** In container mode, make sure the pinned ffmpeg image is present before listening (a pull can take a minute). */
		MEDIA_PREPULL_IMAGE: z.prefault(z.stringbool(), 'true'),
		/** An upload that has produced no first fragment after this long is closed (a truncated or silent input). */
		MEDIA_UPLOAD_FIRST_FRAGMENT_MS: z.prefault(
			z.coerce.number().check(z.int(), z.minimum(100), z.maximum(120_000)),
			20_000,
		),
		/** An upload that produced a fragment and then none for this long is closed. */
		MEDIA_UPLOAD_STALL_MS: z.prefault(z.coerce.number().check(z.int(), z.minimum(100), z.maximum(120_000)), 10_000),
		/** `container` runs the pinned ffmpeg image through `CONTAINER_ENGINE`; `binary` is the ffmpeg of a deployed image. */
		FFMPEG_MODE: z.prefault(z.enum(['container', 'binary']), 'container'),
		CONTAINER_ENGINE: z.prefault(z.enum(['docker', 'podman']), 'docker'),
	})
	.check(
		z.refine(
			(env) => {
				// An unparsable URL is already reported by its own schema.
				if (typeof env.MEDIA_API_URL !== 'string' || !URL.canParse(env.MEDIA_API_URL)) return true;
				const url = new URL(env.MEDIA_API_URL);
				return url.protocol === 'https:' || LOOPBACK_HOSTS.has(url.hostname) || env.MEDIA_API_ALLOW_SERVICE_HTTP;
			},
			{
				path: ['MEDIA_API_URL'],
				message: 'plain http:// to a Service name needs MEDIA_API_ALLOW_SERVICE_HTTP=true',
			},
		),
	);

export interface GatewayConfig {
	port: number;
	host: string;
	ingestToken: string;
	pingIntervalMs: number;
	maxViewers: number;
	maxViewerBufferedBytes: number;
	upgradesPerMinute: number;
	trustProxyHops: number;
	apiUrl: string;
	apiTimeoutMs: number;
	consultationCheckMs: number;
	maxUploads: number;
	maxUploadChunkBytes: number;
	maxUploadBytesPerSecond: number;
	uploadFirstBytesMs: number;
	uploadCloseGraceMs: number;
	uploadMaxFragmentsPerSecond: number;
	uploadMaxSeconds: number;
	transcoderShutdownMs: number;
	prepullImage: boolean;
	uploadFirstFragmentMs: number;
	uploadStallMs: number;
	ffmpegMode: 'container' | 'binary';
	containerEngine: 'docker' | 'podman';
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
		apiUrl: parsed.MEDIA_API_URL,
		apiTimeoutMs: parsed.MEDIA_API_TIMEOUT_MS,
		consultationCheckMs: parsed.MEDIA_CONSULTATION_CHECK_MS,
		maxUploads: parsed.MEDIA_MAX_UPLOADS,
		maxUploadChunkBytes: parsed.MEDIA_MAX_UPLOAD_CHUNK_BYTES,
		maxUploadBytesPerSecond: Math.floor((parsed.MEDIA_MAX_UPLOAD_KBPS * 1000) / 8),
		uploadFirstBytesMs: parsed.MEDIA_UPLOAD_FIRST_BYTES_MS,
		uploadCloseGraceMs: parsed.MEDIA_UPLOAD_CLOSE_GRACE_MS,
		uploadMaxFragmentsPerSecond: parsed.MEDIA_UPLOAD_MAX_FRAGMENTS_PER_SECOND,
		uploadMaxSeconds: parsed.MEDIA_UPLOAD_MAX_SECONDS,
		transcoderShutdownMs: parsed.MEDIA_SHUTDOWN_TRANSCODER_MS,
		prepullImage: parsed.MEDIA_PREPULL_IMAGE,
		uploadFirstFragmentMs: parsed.MEDIA_UPLOAD_FIRST_FRAGMENT_MS,
		uploadStallMs: parsed.MEDIA_UPLOAD_STALL_MS,
		ffmpegMode: parsed.FFMPEG_MODE,
		containerEngine: parsed.CONTAINER_ENGINE,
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
