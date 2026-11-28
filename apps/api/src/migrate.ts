import { createDatabasePool, createDatabase, runMigrations } from './infrastructure/persistence/database.js';

async function main() {
	const pool = createDatabasePool();
	const db = createDatabase(pool);

	try {
		console.log('Applying database migrations...');
		await runMigrations(db);
		console.log('Migrations applied successfully.');
	} finally {
		await pool.end();
	}
}

main().catch((error) => {
	console.error('Migration failed:', error);
	process.exit(1);
});
