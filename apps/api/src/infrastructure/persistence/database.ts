import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { defineRelations, type ExtractTablesWithRelations } from 'drizzle-orm/relations';
import { Client, Pool } from 'pg';
import {
	appointments,
	clinicalEncounters,
	clinicalObservations,
	clinicalPatients,
	directoryProviders,
	monitoringAlerts,
	monitoringBeds,
	monitoringWardCounters,
	monitoringWardEvents,
	outbox,
	outboxAggregateVersions,
	patientLinks,
	schedulingWaitingRoomCounters,
	schedulingWaitingRoomEvents,
	users,
} from './schema.js';

const schema = {
	appointments,
	clinicalEncounters,
	clinicalObservations,
	clinicalPatients,
	directoryProviders,
	monitoringAlerts,
	monitoringBeds,
	monitoringWardCounters,
	monitoringWardEvents,
	outbox,
	outboxAggregateVersions,
	patientLinks,
	schedulingWaitingRoomCounters,
	schedulingWaitingRoomEvents,
	users,
};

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

// Fixed bigint key that serializes concurrent migration runs (pg_advisory_lock).
export const TELEWARD_MIGRATIONS_ADVISORY_LOCK_KEY = 0x74656c6577617264n;

/**
 * Applies pending migrations on one dedicated session that holds the advisory lock, so a
 * second runner waits until the first finished. The session has no query timeout: waiting for
 * the lock or rewriting a table may take longer than the pool's 5 s request budget.
 */
export async function runMigrations(
	connectionString = process.env.DATABASE_URL,
	migrationsFolder = getMigrationsFolder(),
): Promise<void> {
	if (!connectionString) throw new Error('DATABASE_URL is not set (mise.toml sets the local one)');
	const client = new Client({ connectionString, connectionTimeoutMillis: 3000 });
	await client.connect();
	const key = TELEWARD_MIGRATIONS_ADVISORY_LOCK_KEY.toString();
	try {
		await client.query('SELECT pg_advisory_lock($1::bigint)', [key]);
		await migrate(drizzle({ client, relations }), { migrationsFolder });
	} finally {
		// Closing the session releases the lock even if unlocking fails; never mask a migration error.
		await client.query('SELECT pg_advisory_unlock($1::bigint)', [key]).catch(() => undefined);
		await client.end();
	}
}
