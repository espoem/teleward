import { createDatabasePool, runMigrations } from './infrastructure/persistence/database.js';
import { loadHttpConfig } from './config.js';
import { createAccessTokenVerifierFromEnv } from './infrastructure/identity/access-token.js';
import { createApiServer } from './server.js';
import { createShutdown } from './shutdown.js';

const { port, ...httpConfig } = loadHttpConfig();
const pool = createDatabasePool();
const server = createApiServer({ pool, accessTokens: createAccessTokenVerifierFromEnv(), ...httpConfig });

// Registered before any startup work, so a signal during startup migrations also drains.
const shutdown = createShutdown(server, pool, () => process.emit('teleward:drained'));
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, shutdown);

async function start(): Promise<void> {
	if (process.env.AUTO_MIGRATE === 'true') {
		console.log('Applying migrations on startup...');
		await runMigrations();
		console.log('Startup migrations applied.');
	}
	server.listen(port, () => console.log(`api listening on :${port}`));
}

start().catch((error: unknown) => {
	console.error('Failed to run startup migrations:', error);
	process.exitCode = 1;
	shutdown();
});
