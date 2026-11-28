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

// Shutdown ordering: stop accepting requests, finish in-flight ones, close the pool,
// then emit 'teleward:drained' so telemetry.ts can flush OpenTelemetry spans only after
// the HTTP server and the database pool are fully closed. telemetry.ts listens for
// 'teleward:drained' (see its comment) instead of registering its own signal handlers.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
	process.once(signal, () => {
		server.close(() => {
			pool
				.end()
				.then(() => {
					process.emit('teleward:drained');
				})
				.catch((error: unknown) => {
					console.error('database pool close failed:', error);
					process.emit('teleward:drained');
				});
		});
	});
}
