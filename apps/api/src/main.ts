import { createDatabasePool, runMigrations } from './infrastructure/persistence/database.js';
import { loadHttpConfig } from './config.js';
import { createAccessTokenVerifierFromEnv } from './infrastructure/identity/access-token.js';
import { createApiServer } from './server.js';

const port = Number(process.env['PORT'] ?? 3000);
const pool = createDatabasePool();
const server = createApiServer({ pool, accessTokens: createAccessTokenVerifierFromEnv(), ...loadHttpConfig() });

// Stop accepting requests, finish in-flight ones, close the pool, then emit 'teleward:drained'
// so telemetry.ts flushes spans last. Registered before any startup work, so a signal during
// startup migrations also drains.
function shutdown(): void {
	server.close(() => {
		pool
			.end()
			.catch((error: unknown) => console.error('database pool close failed:', error))
			.finally(() => process.emit('teleward:drained'));
	});
}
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
