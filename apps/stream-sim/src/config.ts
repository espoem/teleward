import { Rendition, StreamId } from '@teleward/media-protocol';
import * as z from 'zod/mini';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** `wss:` anywhere, or `ws:` to the local machine only: the producer's secret must not cross a network in clear. */
const GatewayUrl = z.url({ protocol: /^wss?$/ }).check(
	z.refine((value) => {
		if (!URL.canParse(value)) return false;
		const url = new URL(value);
		return url.protocol === 'wss:' || LOOPBACK_HOSTS.has(url.hostname);
	}, 'plain ws:// is allowed to loopback only'),
);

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
});

export interface SimConfig {
	gatewayUrl: string;
	ingestToken: string;
	streamIds: StreamId[];
	renditions: Rendition[];
	engine: 'docker' | 'podman';
	ffmpegMode: 'container' | 'binary';
}

export function loadSimConfig(env: NodeJS.ProcessEnv = process.env): SimConfig {
	const parsed = z.parse(SimEnv, env);
	return {
		gatewayUrl: parsed.GATEWAY_URL,
		ingestToken: parsed.MEDIA_INGEST_TOKEN,
		streamIds: parsed.STREAM_IDS,
		renditions: [...new Set(parsed.RENDITIONS)],
		engine: parsed.CONTAINER_ENGINE,
		ffmpegMode: parsed.FFMPEG_MODE,
	};
}
