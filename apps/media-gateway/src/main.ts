import { createAccessTokenVerifierFromEnv } from '@teleward/identity';
import { pino } from 'pino';
import { loadGatewayConfig } from './config.js';
import { createGateway } from './gateway.js';

const logger = pino({
	name: 'media-gateway',
	redact: ['req.headers.authorization', 'req.headers["sec-websocket-protocol"]'],
});
const config = loadGatewayConfig();
const gateway = createGateway({ config, verifyAccessToken: createAccessTokenVerifierFromEnv(), logger });

// One idempotent shutdown path: close the sockets and the server, then let telemetry flush last.
let stopping = false;
const shutdown = () => {
	if (stopping) return;
	stopping = true;
	gateway
		.close()
		.catch((error: unknown) => logger.error({ err: error }, 'shutdown failed'))
		.finally(() => process.emit('teleward:drained'));
};
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, shutdown);

gateway.server.once('error', (error) => {
	logger.error({ err: error }, 'media-gateway failed to start');
	process.exitCode = 1;
	shutdown();
});
gateway.server.listen(config.port, config.host, () =>
	logger.info({ port: config.port, host: config.host }, 'listening'),
);
