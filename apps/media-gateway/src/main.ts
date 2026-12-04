import { onStopRequested } from './lifecycle.js';
import { ensureImage, runFfmpeg, UPLOAD_CEILING } from '@teleward/ffmpeg';
import { createAccessTokenVerifierFromEnv } from '@teleward/identity';
import { pino } from 'pino';
import { configWarnings, loadGatewayConfig } from './config.js';
import { createConsultationAuthorizer } from './consultation-access.js';
import { createGateway, type Gateway } from './gateway.js';
import { transcodeArgs, type SpawnTranscoder } from './upload.js';

const logger = pino({
	name: 'media-gateway',
	redact: ['req.headers.authorization', 'req.headers["sec-websocket-protocol"]'],
});

let gateway: Gateway | undefined;
let stopping = false;
/** Aborts a pull that is still running when a stop signal arrives. */
const stop = new AbortController();

// One idempotent exit path for a signal and for a failed start: close what exists, then let telemetry flush last.
// Nothing keeps the event loop alive afterwards, so the process ends with the exit code already set (0 on a signal).
function shutdown(): void {
	if (stopping) return;
	stopping = true;
	stop.abort();
	(gateway?.close() ?? Promise.resolve())
		.catch((error: unknown) => logger.error({ err: error }, 'shutdown failed'))
		.finally(() => process.emit('teleward:drained'));
}

function fail(error: unknown): void {
	logger.error({ err: error }, 'media-gateway failed to start');
	process.exitCode = 1;
	shutdown();
}

/** A pull of the 30 MB image on a slow link. */
const PREPULL_TIMEOUT_MS = 300_000;

onStopRequested(shutdown);

try {
	const config = loadGatewayConfig();
	for (const warning of configWarnings(config)) logger.warn(warning);
	const verifyAccessToken = createAccessTokenVerifierFromEnv();
	if (!stopping) {
		const authorizeConsultation = createConsultationAuthorizer({
			apiUrl: config.apiUrl,
			timeoutMs: config.apiTimeoutMs,
		});
		const spawnTranscoder: SpawnTranscoder = (container) =>
			runFfmpeg({
				mode: config.ffmpegMode,
				engine: config.containerEngine,
				label: 'media-gateway-upload',
				args: transcodeArgs(container, config.uploadMaxSeconds),
				stdin: 'pipe',
				ceiling: UPLOAD_CEILING,
				onDiagnostic: (ffmpeg) => logger.warn({ ffmpeg }, 'ffmpeg'),
			});
		// The first upload on a fresh host must not pay for the image pull inside its first-fragment deadline, so the
		// gateway has the image before it listens. A failure is logged and the gateway starts anyway.
		if (config.ffmpegMode === 'container' && config.prepullImage) {
			const image = await ensureImage(config.containerEngine, PREPULL_TIMEOUT_MS, config.containerEngine, stop.signal);
			if (image === 'failed') logger.error('the ffmpeg image is not available; uploads will fail until it is');
			else logger.info({ image }, 'ffmpeg image ready');
		}
		// A stop signal during the pull aborted it; there is nothing to start.
		if (!stopping) {
			const started = createGateway({ config, verifyAccessToken, authorizeConsultation, spawnTranscoder, logger });
			gateway = started;
			started.server.once('error', fail);
			started.server.listen(config.port, config.host, () =>
				logger.info({ port: config.port, host: config.host }, 'listening'),
			);
		}
	}
} catch (error) {
	fail(error);
}
