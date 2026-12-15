import { Rendition, StreamId } from '@teleward/media-protocol';
import { isLoopbackHost } from '@teleward/runtime/loopback';
import * as z from 'zod/mini';

/** `wss:` anywhere, or `ws:` to the local machine or to an in-cluster Service when explicitly enabled. */
const GatewayUrl = z.url({ protocol: /^wss?$/ });
/** A DNS host name only: no userinfo, no IPv4 literal and no control characters. */
const ClusterHost = z.hostname();

const StreamIdList = z.pipe(
	z.pipe(
		z.string(),
		z.transform((value) => value.split(',').map((id) => id.trim())),
	),
	z.array(StreamId).check(z.minLength(1), z.maxLength(16)),
);

const RenditionList = z.pipe(
	z.pipe(
		z.string(),
		z.transform((value) => value.split(',').map((rendition) => rendition.trim())),
	),
	z.array(Rendition).check(z.minLength(1), z.maxLength(2)),
);

const SimEnv = z.object({
	GATEWAY_URL: z.prefault(GatewayUrl, 'ws://127.0.0.1:8090'),
	MEDIA_INGEST_TOKEN: z.string().check(z.minLength(32), z.maxLength(256)),
	/** Comma-separated Stream ids, one synthetic Bed each. */
	STREAM_IDS: z.prefault(StreamIdList, 'bed-1'),
	/** Comma-separated Renditions each Bed publishes: `360p` for the grid, `720p` for Focus. Default both. */
	RENDITIONS: z.prefault(RenditionList, '360p,720p'),
	CONTAINER_ENGINE: z.prefault(z.enum(['docker', 'podman']), 'docker'),
	FFMPEG_MODE: z.prefault(z.enum(['container', 'binary']), 'container'),
	/** Kubernetes-only switch: plain ws to an in-cluster Service. Never set it outside a trusted cluster network. */
	SIM_ALLOW_CLUSTER_WS: z.prefault(
		z.pipe(
			z.enum(['0', '1']),
			z.transform((v) => v === '1'),
		),
		'0',
	),
	/** When true, each StreamId gets a distinct visual lavfi source and loop duration instead of shared 2-container fanout. */
	STREAM_SIM_DISTINCT: z.prefault(z.stringbool(), 'false'),
});

/** The raw authority, before WHATWG URL canonicalisation, so a switch cannot hide userinfo or control characters. */
function rawHostOf(value: string): string | undefined {
	const scheme = /^(?:ws|wss):\/\/([^/?#]*)/.exec(value)?.[1];
	if (scheme === undefined || scheme.includes('@')) return undefined;
	const colon = scheme.lastIndexOf(':');
	return colon === -1 ? scheme : scheme.slice(0, colon);
}

export interface SimConfig {
	gatewayUrl: string;
	ingestToken: string;
	streamIds: StreamId[];
	renditions: Rendition[];
	engine: 'docker' | 'podman';
	ffmpegMode: 'container' | 'binary';
	distinct: boolean;
}

export function loadSimConfig(env: NodeJS.ProcessEnv = process.env): SimConfig {
	const parsed = z.parse(SimEnv, env);
	const rawUrl = env['GATEWAY_URL'] ?? 'ws://127.0.0.1:8090';
	const url = new URL(parsed.GATEWAY_URL);
	if (url.protocol === 'ws:' && !isLoopbackHost(url.hostname)) {
		const rawHost = rawHostOf(rawUrl);
		// z.url canonicalises the value, so require the raw host to equal the parsed one exactly. This rejects
		// case folds, stripped control characters, userinfo and IP literals that a cluster switch must not admit.
		if (
			!parsed.SIM_ALLOW_CLUSTER_WS ||
			rawHost !== url.hostname ||
			z.ipv4().safeParse(rawHost).success ||
			!ClusterHost.safeParse(rawHost).success
		) {
			throw new Error('GATEWAY_URL: plain ws:// is allowed to loopback only');
		}
	}
	return {
		gatewayUrl: parsed.GATEWAY_URL,
		ingestToken: parsed.MEDIA_INGEST_TOKEN,
		streamIds: parsed.STREAM_IDS,
		renditions: [...new Set(parsed.RENDITIONS)],
		engine: parsed.CONTAINER_ENGINE,
		ffmpegMode: parsed.FFMPEG_MODE,
		distinct: parsed.STREAM_SIM_DISTINCT,
	};
}
