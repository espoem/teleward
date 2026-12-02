import { pino } from 'pino';
import { loadSimConfig } from './config.js';
import { createFfmpegSpawner } from './ffmpeg.js';
import { runProducer } from './producer.js';

const logger = pino({ name: 'stream-sim' });
const config = loadSimConfig();
const spawnFfmpeg = createFfmpegSpawner({ mode: config.ffmpegMode, engine: config.engine, logger });

// One idempotent shutdown path: abort every producer; each stops its ffmpeg and closes its socket.
const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => controller.abort());

// One producer, and so one ffmpeg, per Rendition of each Bed.
await Promise.all(
	config.streamIds.flatMap((streamId) =>
		config.renditions.map((rendition) =>
			runProducer({
				gatewayUrl: config.gatewayUrl,
				ingestToken: config.ingestToken,
				streamId,
				rendition,
				spawnFfmpeg,
				logger,
				signal: controller.signal,
			}),
		),
	),
);
