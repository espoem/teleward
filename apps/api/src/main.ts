import { createDatabase, createDatabasePool, runMigrations } from './infrastructure/persistence/database.js';
import { httpConfigWarnings, loadHttpConfig, loadMonitoringConfig, loadRelayConfig } from './config.js';
import { createRelayClient, startOutboxRelay, type RelayRunner } from './infrastructure/messaging/outbox-relay.js';
import { createAccessTokenVerifierFromEnv } from '@teleward/identity';
import { createApiServer } from './server.js';
import { onStopRequested } from '@teleward/runtime/lifecycle';
import { createShutdown } from './shutdown.js';
import { loadTriageConfig } from './triage/config.js';

const { port, ...httpConfig } = loadHttpConfig();
for (const warning of httpConfigWarnings(httpConfig)) console.warn(warning);
const pool = createDatabasePool();
const server = createApiServer({
	pool,
	accessTokens: createAccessTokenVerifierFromEnv(),
	monitoring: loadMonitoringConfig(),
	triage: loadTriageConfig(),
	...httpConfig,
});
let relay: RelayRunner | undefined;
// Aborted by the first signal: a startup migration that waits for the lock must not keep the process alive.
const startup = new AbortController();

// `@teleward/runtime/lifecycle`, the first preload, already caught any signal that came while modules loaded; a signal during
// the startup migrations also drains, and one that came earlier is answered here at once.
const shutdown = createShutdown(server, pool, () => process.emit('teleward:drained'), {
	abortStartup: () => startup.abort(new Error('shutting down')),
	endStreams: () => server.endStreams(),
	beforePoolClose: async () => relay?.stop(),
});
onStopRequested(shutdown);

async function start(): Promise<void> {
	if (process.env.AUTO_MIGRATE === 'true') {
		console.log('Applying migrations on startup...');
		await runMigrations(undefined, undefined, startup.signal);
		console.log('Startup migrations applied.');
	}
	// A signal that arrived while the migrations ended: drain, do not start serving.
	if (startup.signal.aborted) return;
	const relayConfig = loadRelayConfig();
	// The relay needs EventBridge: without EVENT_BUS_NAME (a stack with no AWS) rows wait in the outbox.
	if (relayConfig) {
		relay = startOutboxRelay(createDatabase(pool), { client: createRelayClient(), ...relayConfig });
		console.log(`outbox relay publishing to ${relayConfig.eventBusName}`);
	}
	server.listen(port, () => console.log(`api listening on :${port}`));
}

start().catch((error: unknown) => {
	// The signal handler already drains; the aborted migration is the expected end, not a failure.
	if (startup.signal.aborted) return;
	console.error('Failed to run startup migrations:', error);
	process.exitCode = 1;
	shutdown();
});
