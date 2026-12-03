import { onStopRequested } from './lifecycle.js';
import { runFfmpeg } from '@teleward/ffmpeg';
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

// One idempotent exit path for a signal and for a failed start: close what exists, then let telemetry flush last.
// Nothing keeps the event loop alive afterwards, so the process ends with the exit code already set (0 on a signal).
function shutdown(): void {
	if (stopping) return;
	stopping = true;
	(gateway?.close() ?? Promise.resolve())
		.catch((error: unknown) => logger.error({ err: error }, 'shutdown failed'))
		.finally(() => process.emit('teleward:drained'));
}

function fail(error: unknown): void {
	logger.error({ err: error }, 'media-gateway failed to start');
	process.exitCode = 1;
	shutdown();
}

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
				args: transcodeArgs(container),
				stdin: 'pipe',
				onDiagnostic: (ffmpeg) => logger.warn({ ffmpeg }, 'ffmpeg'),
			});
		const started = createGateway({ config, verifyAccessToken, authorizeConsultation, spawnTranscoder, logger });
		gateway = started;
		started.server.once('error', fail);
		started.server.listen(config.port, config.host, () =>
			logger.info({ port: config.port, host: config.host }, 'listening'),
		);
	}
} catch (error) {
	fail(error);
}
