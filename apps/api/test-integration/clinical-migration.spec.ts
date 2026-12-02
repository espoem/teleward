import { cpSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { getMigrationsFolder, runMigrations } from '../src/infrastructure/persistence/database.js';

// The clinical integrity migration (FKs, value-set CHECKs, uuidv7 ids) over data written before it existed.
const NEW_MIGRATION = 'clinical_integrity';

/** A migrations folder holding every migration before the integrity one. */
function legacyMigrations(): string {
	const source = getMigrationsFolder();
	const target = mkdtempSync(join(tmpdir(), 'legacy-migrations-'));
	// Folder names start with a timestamp, so "before" is a plain sort: later migrations are left out too.
	const names = readdirSync(source).toSorted();
	for (const name of names.slice(
		0,
		names.findIndex((candidate) => candidate.endsWith(NEW_MIGRATION)),
	)) {
		cpSync(join(source, name), join(target, name), { recursive: true });
	}
	return target;
}

async function withClient<T>(uri: string, run: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ connectionString: uri });
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

describe('clinical integrity migration over legacy rows (checklist G)', () => {
	let container: StartedPostgreSqlContainer;

	beforeAll(async () => {
		container = await new PostgreSqlContainer('docker.io/library/postgres:18.7-alpine').start();
	}, 60_000);

	afterAll(async () => {
		await container?.stop();
	});

	async function freshDatabase(name: string): Promise<string> {
		const admin = new Client({ connectionString: container.getConnectionUri() });
		await admin.connect();
		await admin.query(`CREATE DATABASE ${name}`);
		await admin.end();
		const url = new URL(container.getConnectionUri());
		url.pathname = `/${name}`;
		return url.toString();
	}

	it('applies over valid and sloppy legacy rows, then binds every new row', async () => {
		const uri = await freshDatabase('legacy_ok');
		await runMigrations(uri, legacyMigrations());
		await withClient(uri, async (client) => {
			const { rows } = await client.query(
				"INSERT INTO clinical_patients (name, birth_date) VALUES ('Legacy', '1990-01-01') RETURNING id",
			);
			const patientId = rows[0].id;
			// What the first version of the api could store: free-text status, an empty value.
			await client.query("INSERT INTO clinical_encounters (patient_id, status) VALUES ($1, 'bogus-status')", [
				patientId,
			]);
			await client.query("INSERT INTO clinical_observations (patient_id, code, value) VALUES ($1, 'x', '')", [
				patientId,
			]);
		});

		await runMigrations(uri);

		await withClient(uri, async (client) => {
			const { rows } = await client.query("SELECT id FROM clinical_patients WHERE name = 'Legacy'");
			const patientId = rows[0].id;
			// Legacy rows survive untouched.
			expect((await client.query('SELECT count(*)::int AS n FROM clinical_encounters')).rows[0].n).toBe(1);
			// New rows are checked: an unknown status, an orphan and an unknown encounter are refused by PostgreSQL itself.
			await expect(
				client.query("INSERT INTO clinical_encounters (patient_id, status) VALUES ($1, 'bogus')", [patientId]),
			).rejects.toMatchObject({ code: '23514' });
			await expect(
				client.query("INSERT INTO clinical_encounters (patient_id) VALUES ('019d0000-0000-7000-8000-00000000dead')"),
			).rejects.toMatchObject({ code: '23503' });
			await expect(
				client.query(
					"INSERT INTO clinical_observations (patient_id, encounter_id, code, value) VALUES ($1, '019d0000-0000-7000-8000-00000000dead', 'x', 'y')",
					[patientId],
				),
			).rejects.toMatchObject({ code: '23503' });
			// New ids are uuidv7: they sort by creation time.
			const ids = (
				await client.query(
					"INSERT INTO clinical_patients (name, birth_date) SELECT 'n' || g, '2000-01-01' FROM generate_series(1, 3) g RETURNING id",
				)
			).rows.map((row) => row.id as string);
			expect(ids.every((id) => id[14] === '7')).toBe(true);
			expect([...ids].toSorted()).toEqual(ids);
		});
	});

	it('refuses to run over an orphan row, and leaves the schema as it was', async () => {
		const uri = await freshDatabase('legacy_orphan');
		await runMigrations(uri, legacyMigrations());
		await withClient(uri, (client) =>
			client.query("INSERT INTO clinical_encounters (patient_id) VALUES ('019d0000-0000-7000-8000-00000000dead')"),
		);

		// Drizzle wraps the PostgreSQL error as `cause`.
		await expect(runMigrations(uri)).rejects.toMatchObject({ cause: { code: '23503' } });

		await withClient(uri, async (client) => {
			// The migration is one transaction: no constraint and no new default survived.
			const constraints = await client.query(
				"SELECT conname FROM pg_constraint WHERE conrelid = 'clinical_encounters'::regclass AND contype IN ('f', 'c')",
			);
			expect(constraints.rows).toEqual([]);
			expect((await client.query('SELECT count(*)::int AS n FROM clinical_encounters')).rows[0].n).toBe(1);
		});
	});
});
