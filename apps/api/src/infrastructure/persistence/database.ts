import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { defineRelations, type ExtractTablesWithRelations } from 'drizzle-orm/relations';
import { Pool } from 'pg';
import * as schema from './schema.js';

export const relations = defineRelations(schema);
export type DatabaseRelations = ExtractTablesWithRelations<{}, typeof schema>;
export type Database = NodePgDatabase<DatabaseRelations>;

export function createDatabasePool(connectionString = process.env.DATABASE_URL): Pool {
	if (!connectionString) throw new Error('DATABASE_URL is not set (mise.toml sets the local one)');
	const pool = new Pool({
		connectionString,
		// Fail fast instead of hanging on a host that drops packets, so /health can answer 503.
		connectionTimeoutMillis: 3000,
		query_timeout: 5000,
	});
	// An idle client errors when the database goes away; without a listener Node crashes the
	// process. Log it instead: the next query fails and /health reports the database as down.
	pool.on('error', (error) => console.error('database pool error:', error.message));
	return pool;
}

export function createDatabase(pool: Pool): Database {
	return drizzle({ client: pool, relations });
}

/** The SQL migrations live in src; this module sits three levels deep in both src and dist. */
export function getMigrationsFolder(): string {
	return resolve(dirname(fileURLToPath(import.meta.url)), '../../../src/infrastructure/persistence/migrations');
}

export async function runMigrations(db: Database, migrationsFolder?: string): Promise<void> {
	const folder = migrationsFolder || getMigrationsFolder();
	await migrate(db, { migrationsFolder: folder });
}
