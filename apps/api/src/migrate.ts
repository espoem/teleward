import { runMigrations } from './infrastructure/persistence/database.js';

console.log('Applying database migrations...');
runMigrations()
	.then(() => console.log('Migrations applied successfully.'))
	.catch((error: unknown) => {
		console.error('Migration failed:', error);
		process.exitCode = 1;
	});
