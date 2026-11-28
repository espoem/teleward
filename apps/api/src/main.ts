import { createDatabase, createDatabasePool, runMigrations } from './infrastructure/persistence/database.js';
import { createApiServer } from './server.js';

const port = Number(process.env['PORT'] ?? 3000);
const pool = createDatabasePool();
const db = createDatabase(pool);

if (process.env.AUTO_MIGRATE === 'true') {
	try {
		console.log('Applying migrations on startup...');
		await runMigrations(db);
		console.log('Startup migrations applied.');
	} catch (error) {
		console.error('Failed to run startup migrations:', error);
		process.exit(1);
	}
}

const server = createApiServer({ pool });
server.listen(port, () => {
	console.log(`api listening on :${port}`);
});

// Stop accepting requests, finish in-flight ones, close the pool; the process exits once idle.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
	process.once(signal, () => {
		server.close(() => void pool.end());
	});
}
