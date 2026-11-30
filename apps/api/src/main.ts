import { EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { createDatabase, createDatabasePool, runMigrations } from './infrastructure/persistence/database.js';
import { loadHttpConfig, loadMonitoringConfig, loadRelayConfig } from './config.js';
import { startOutboxRelay, type RelayRunner } from './monitoring/outbox-relay.js';
import { createAccessTokenVerifierFromEnv } from '@teleward/identity';
import { createApiServer } from './server.js';
import { createShutdown } from './shutdown.js';

const { port, ...httpConfig } = loadHttpConfig();
const pool = createDatabasePool();
const server = createApiServer({
	pool,
	accessTokens: createAccessTokenVerifierFromEnv(),
	monitoring: loadMonitoringConfig(),
	...httpConfig,
});
let relay: RelayRunner | undefined;

// Registered before any startup work, so a signal during startup migrations also drains.
const shutdown = createShutdown(server, pool, () => process.emit('teleward:drained'), {
	endStreams: () => server.endStreams(),
	beforePoolClose: async () => relay?.stop(),
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, shutdown);

async function start(): Promise<void> {
	if (process.env.AUTO_MIGRATE === 'true') {
		console.log('Applying migrations on startup...');
		await runMigrations();
		console.log('Startup migrations applied.');
	}
	const relayConfig = loadRelayConfig();
	// The relay needs EventBridge: without EVENT_BUS_NAME (a stack with no AWS) rows wait in the outbox.
	if (relayConfig) {
		relay = startOutboxRelay(createDatabase(pool), { client: new EventBridgeClient({}), ...relayConfig });
		console.log(`outbox relay publishing to ${relayConfig.eventBusName}`);
	}
	server.listen(port, () => console.log(`api listening on :${port}`));
}

start().catch((error: unknown) => {
	console.error('Failed to run startup migrations:', error);
	process.exitCode = 1;
	shutdown();
});
