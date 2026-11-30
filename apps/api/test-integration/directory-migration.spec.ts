import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { getMigrationsFolder, runMigrations } from '../src/infrastructure/persistence/database.js';

const BASELINE = '20261128234037_sturdy_chameleon';

describe('directory read model migration', () => {
	let container: StartedPostgreSqlContainer;
	let client: Client;

	beforeAll(async () => {
		container = await new PostgreSqlContainer('docker.io/library/postgres:18.7-alpine').start();
		const uri = container.getConnectionUri();
		// Apply only the baseline migration first, as an already-deployed database would have it.
		const baselineOnly = await mkdtemp(join(tmpdir(), 'baseline-'));
		await cp(join(getMigrationsFolder(), BASELINE), join(baselineOnly, BASELINE), { recursive: true });
		await runMigrations(uri, baselineOnly);
		client = new Client({ connectionString: uri });
		await client.connect();
		await client.query(
			`INSERT INTO directory_providers (source_id, name, specialty) VALUES ('legacy-1', 'Legacy clinic', 'Cardiology')`,
		);
		await runMigrations(uri);
	});

	afterAll(async () => {
		await client?.end();
		await container?.stop();
	});

	it('applies over rows of the old placeholder table and clears them', async () => {
		const { rows } = await client.query('SELECT count(*)::int AS n FROM directory_providers');
		expect(rows[0].n).toBe(0);
	});

	it('replaces the placeholder columns with the read model columns', async () => {
		const { rows } = await client.query(
			`SELECT column_name FROM information_schema.columns WHERE table_name = 'directory_providers'`,
		);
		const names = rows.map((row) => row.column_name);
		expect(names).toEqual(expect.arrayContaining(['natural_key', 'version', 'event_time', 'content_hash', 'address']));
		expect(names).not.toContain('source_id');
		expect(names).not.toContain('specialty');
	});

	it('creates the trigram and keyset indexes', async () => {
		const { rows } = await client.query(
			`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'directory_providers'`,
		);
		const defs = Object.fromEntries(rows.map((row) => [row.indexname, row.indexdef as string]));
		expect(defs.directory_providers_name_trgm_idx).toContain('gin_trgm_ops');
		expect(defs.directory_providers_municipality_trgm_idx).toContain('gin_trgm_ops');
		expect(defs.directory_providers_name_id_idx).toContain('(name, id)');
	});

	it.each([
		['ico with seven digits', { ico: '1234567' }],
		['version zero', { version: 0 }],
		['malformed content hash', { content_hash: 'md5:abc' }],
		['whitespace-only name', { name: '   ' }],
	])('rejects %s at the database level', async (_label, override) => {
		const row = {
			natural_key: 'nrpzs:12345678:X',
			version: 1,
			event_id: 'e',
			event_time: '2026-01-01T00:00:00Z',
			content_hash: `sha256:${'a'.repeat(64)}`,
			ico: '12345678',
			place_of_care_id: 'X',
			name: 'Clinic',
			provider_type: 'ambulance',
			specialties: ['x'],
			address: '{}',
			contacts: '{}',
			attribution: '{}',
			...override,
		};
		const columns = Object.keys(row);
		await expect(
			client.query(
				`INSERT INTO directory_providers (${columns.join(',')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')})`,
				Object.values(row),
			),
		).rejects.toThrow(/violates check constraint/);
	});
});
