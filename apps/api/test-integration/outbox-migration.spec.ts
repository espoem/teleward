import { cpSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { getMigrationsFolder, runMigrations } from '../src/infrastructure/persistence/database.js';

// The outbox order migration over outbox rows written before aggregate versions existed.
// This migration and every one after it (the counter CHECK builds on it) are left out of the legacy set.
const NEW_MIGRATIONS = ['outbox_order_and_bounds', 'outbox_version_counter_positive'];

function legacyMigrations(): string {
	const source = getMigrationsFolder();
	const target = mkdtempSync(join(tmpdir(), 'legacy-outbox-'));
	for (const name of readdirSync(source).toSorted()) {
		if (!NEW_MIGRATIONS.some((migration) => name.endsWith(migration)))
			cpSync(join(source, name), join(target, name), { recursive: true });
	}
	return target;
}

describe('outbox order migration over legacy rows (checklist G)', () => {
	let container: StartedPostgreSqlContainer;

	beforeAll(async () => {
		container = await new PostgreSqlContainer('docker.io/library/postgres:18.7-alpine').start();
	}, 60_000);

	afterAll(async () => {
		await container?.stop();
	});

	it('numbers old rows per aggregate in write order, starts the counter after them, and binds new rows', async () => {
		const uri = container.getConnectionUri();
		await runMigrations(uri, legacyMigrations());
		const client = new Client({ connectionString: uri });
		await client.connect();
		try {
			const insert = (aggregate: string, at: string) =>
				client.query(
					`INSERT INTO outbox (id, aggregate_type, aggregate_id, event_type, payload, created_at)
					 VALUES ($1, 't', $2, 'e', '{}', $3)`,
					[crypto.randomUUID(), aggregate, at],
				);
			await insert('a', '2026-01-01T00:00:03Z');
			await insert('a', '2026-01-01T00:00:01Z');
			await insert('b', '2026-01-01T00:00:02Z');
			await insert('a', '2026-01-01T00:00:02Z');

			await runMigrations(uri);

			const versions = async (aggregate: string) =>
				(
					await client.query('SELECT aggregate_version AS v FROM outbox WHERE aggregate_id = $1 ORDER BY created_at', [
						aggregate,
					])
				).rows.map((row) => row.v);
			expect(await versions('a')).toEqual([1, 2, 3]);
			expect(await versions('b')).toEqual([1]);
			const counters = await client.query(
				'SELECT aggregate_id, last_version FROM outbox_aggregate_versions ORDER BY 1',
			);
			expect(counters.rows).toEqual([
				{ aggregate_id: 'a', last_version: 3 },
				{ aggregate_id: 'b', last_version: 1 },
			]);
			// The column is NOT NULL and unique per aggregate from now on.
			await expect(
				client.query(
					"INSERT INTO outbox (id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1, 't', 'a', 'e', '{}')",
					[crypto.randomUUID()],
				),
			).rejects.toThrow(/aggregate_version/);
			// The counter never holds a version below 1.
			for (const bad of [0, -1]) {
				await expect(
					client.query("INSERT INTO outbox_aggregate_versions VALUES ('t', $1, $2)", [`bad${bad}`, bad]),
				).rejects.toThrow(/outbox_aggregate_versions_positive/);
			}
		} finally {
			await client.end();
		}
	});
});
