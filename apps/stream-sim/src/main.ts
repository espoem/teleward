import { pino } from 'pino';
import { loadSimConfig } from './config.js';
import { createFanoutSpawner, createFfmpegSpawner } from './ffmpeg.js';
import { runProducer } from './producer.js';

const logger = pino({ name: 'stream-sim' });
const config = loadSimConfig();
const rawSpawner = createFfmpegSpawner({
	mode: config.ffmpegMode,
	engine: config.engine,
	logger,
	distinct: config.distinct,
});
const spawnFfmpeg = config.distinct ? rawSpawner : createFanoutSpawner(rawSpawner);

// One idempotent shutdown path: abort every producer; each stops its virtual ffmpeg handle and closes its socket.
const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => controller.abort());

// One producer per Rendition of each Bed, fanning out from one shared ffmpeg encoder per Rendition.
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
