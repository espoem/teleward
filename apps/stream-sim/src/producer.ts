import { setTimeout as sleep } from 'node:timers/promises';
import { streamPath, type Rendition, type StreamId } from '@teleward/media-protocol';
import { ExponentialBackoff } from 'cockatiel';
import type { Logger } from 'pino';
import { WebSocket } from 'ws';
import type { FfmpegProcess, SpawnFfmpeg } from './ffmpeg.js';

/** A producer that falls this far behind the gateway is restarted instead of buffering without bound. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/** A connection that lasted this long counts as healthy, so the next failure starts the backoff from the start. */
const HEALTHY_AFTER_MS = 5000;

export interface ProducerOptions {
	gatewayUrl: string;
	ingestToken: string;
	streamId: StreamId;
	/** Which Rendition this producer pushes; one producer per Rendition of a Stream. Default 360p. */
	rendition?: Rendition;
	spawnFfmpeg: SpawnFfmpeg;
	logger: Logger;
	signal: AbortSignal;
	/** Backoff bounds between attempts, in milliseconds. */
	retry?: { initialDelay: number; maxDelay: number };
}

/**
 * Pushes one Rendition of one synthetic Stream to the gateway until `signal` aborts. When the gateway or ffmpeg goes away it
 * reconnects with exponential backoff and jitter, so a gateway restart heals without operator action.
 */
export async function runProducer(options: ProducerOptions): Promise<void> {
	const { signal, logger, streamId } = options;
	const retry = new ExponentialBackoff({ initialDelay: 500, maxDelay: 15_000, ...options.retry });
	let backoff = retry.next();
	while (!signal.aborted) {
		const startedAt = Date.now();
		await pushOnce(options);
		if (signal.aborted) break;
		if (Date.now() - startedAt >= HEALTHY_AFTER_MS) backoff = retry.next();
		logger.warn({ streamId, retryInMs: backoff.duration }, 'producer disconnected');
		await sleep(backoff.duration, undefined, { signal }).catch(() => undefined);
		backoff = backoff.next(undefined);
	}
}

/** One connection: resolves when the socket closed and ffmpeg ended, for any reason. */
async function pushOnce({
	gatewayUrl,
	ingestToken,
	streamId,
	rendition = '360p',
	spawnFfmpeg,
	logger,
	signal,
}: ProducerOptions) {
	const socket = new WebSocket(new URL(streamPath('ingest', streamId, rendition), gatewayUrl), {
		headers: { authorization: `Bearer ${ingestToken}` },
	});
	let ffmpeg: FfmpegProcess | undefined;
	const stop = () => {
		ffmpeg?.stop();
		if (socket.readyState === WebSocket.OPEN) socket.close(1000, 'stopping');
		else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
	};
	signal.addEventListener('abort', stop, { once: true });

	const closed = new Promise<void>((resolve) => {
		socket.once('close', () => resolve());
		socket.once('error', (error) => logger.warn({ err: error, streamId }, 'gateway connection error'));
	});
	socket.once('open', () => {
		logger.info({ streamId, rendition }, 'connected to the gateway');
		ffmpeg = spawnFfmpeg(streamId, rendition);
		ffmpeg.stdout.on('data', (chunk: Buffer) => {
			if (socket.bufferedAmount > MAX_BUFFERED_BYTES) return stop();
			socket.send(chunk);
		});
		void ffmpeg.exited.then(stop);
	});
	await closed;
	ffmpeg?.stop();
	await ffmpeg?.exited;
	signal.removeEventListener('abort', stop);
}
