import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';

const MIGRATIONS = resolve(import.meta.dirname, '../../api/src/infrastructure/persistence/migrations');

export interface TestDatabase {
	pool: Pool;
	stop(): Promise<void>;
}

/** A real PostgreSQL 18.7 with every api migration applied, in name order, as the api would apply them. */
export async function startDatabase(): Promise<TestDatabase> {
	const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
		'docker.io/library/postgres:18.7-alpine',
	).start();
	const pool = new Pool({ connectionString: container.getConnectionUri() });
	for (const name of readdirSync(MIGRATIONS).toSorted()) {
		const sql = readFileSync(resolve(MIGRATIONS, name, 'migration.sql'), 'utf8');
		for (const statement of sql.split('--> statement-breakpoint')) await pool.query(statement);
	}
	return {
		pool,
		stop: async () => {
			await pool.end();
			await container.stop();
		},
	};
}
