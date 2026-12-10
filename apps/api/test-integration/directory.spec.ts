import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createDatabase, createDatabasePool, runMigrations } from '../src/infrastructure/persistence/database.js';
import { directoryProviders } from '../src/infrastructure/persistence/schema.js';
import { createApiServer } from '../src/server.js';
import { createTestDatabase, type TestDatabase } from './support/database.js';

interface Seed {
	name: string;
	municipality: string;
	specialties: string[];
}

const SEEDS: Seed[] = [
	{ name: 'Alpha Clinic', municipality: 'Praha', specialties: ['pediatrie'] },
	{ name: 'Beta Hospital', municipality: 'Brno', specialties: ['kardiologie', 'pediatrie'] },
	{ name: 'Gamma Surgery', municipality: 'Ostrava', specialties: ['chirurgie'] },
	{ name: '100% Care', municipality: 'Praha', specialties: ['kardiologie'] },
	{ name: 'Snake_case Doctors', municipality: 'Plzeň', specialties: ['chirurgie'] },
	{ name: 'Delta Centre', municipality: 'Praha', specialties: ['pediatrie'] },
];

const names = (page: { items: { name: string }[] }) => page.items.map((item) => item.name);

describe('directory HTTP seam against PostgreSQL 18.7', () => {
	let database: TestDatabase;
	let pool: Pool;
	let base: string;
	let close: () => Promise<void>;
	const ids = new Map<string, string>();

	beforeAll(async () => {
		database = await createTestDatabase('directory');
		const uri = database.connectionUri;
		await runMigrations(uri);
		pool = createDatabasePool(uri);
		const rows = await createDatabase(pool)
			.insert(directoryProviders)
			.values(
				SEEDS.map((seed, index) => ({
					naturalKey: `nrpzs:00064203:${index}`,
					version: 1,
					eventId: `evt-${index}`,
					eventTime: new Date('2026-11-01T10:00:00Z'),
					contentHash: `sha256:${String(index).repeat(64)}`,
					ico: '00064203',
					placeOfCareId: String(index),
					name: seed.name,
					providerType: 'Ambulance',
					specialties: seed.specialties,
					address: {
						region: 'Kraj',
						district: 'Okres',
						municipality: seed.municipality,
						postal_code: '15006',
						street: 'V Úvalu',
						house_number: '84',
						country_code: 'CZ',
					},
					geo: { latitude: 50.07, longitude: 14.34 },
					contacts: { phone: '+420 111 222 333', email: null, website: 'https://example.cz/' },
					attribution: {
						source_name: 'NRPZS (ÚZIS ČR)',
						source_url: null,
						licence: 'CC BY 4.0',
						retrieved_at: '2026-11-01T10:00:00Z',
						// Rows from contracts 0.2.0 carry the CC BY 4.0 notice; rows stored from 0.1.0 events have none.
						...(seed.name === 'Alpha Clinic'
							? {
									acknowledgement: {
										source: 'nrpzs',
										licence: 'CC BY 4.0',
										notice_url: 'https://creativecommons.org/licenses/by/4.0/',
										credited_to: 'ÚZIS ČR',
									},
								}
							: {}),
					},
				})),
			)
			.returning();
		for (const row of rows) ids.set(row.name, row.id);
		const server = createApiServer({ pool, directoryRateLimitPerMinute: 10_000 });
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		close = () => new Promise<void>((resolve) => server.close(() => resolve()));
	});

	afterAll(async () => {
		await close?.();
		await pool?.end();
		await database?.drop();
	});

	async function list(query = '') {
		const response = await fetch(`${base}/directory/providers${query}`);
		expect(response.status).toBe(200);
		return (await response.json()) as { items: { name: string }[]; total: number; nextCursor: string | null };
	}

	it('returns every provider ordered by name when no filter is set', async () => {
		const page = await list();
		const expected = await pool.query('SELECT name FROM directory_providers ORDER BY name, id');
		expect(names(page)).toEqual(expected.rows.map((row) => row.name));
		expect(page.total).toBe(6);
		expect(page.items).toHaveLength(6);
	});

	it('filters by name, case-insensitively', async () => {
		expect(names(await list('?search=hospital'))).toEqual(['Beta Hospital']);
	});

	it('filters by specialty', async () => {
		expect(names(await list('?specialty=chirurgie')).toSorted()).toEqual(['Gamma Surgery', 'Snake_case Doctors']);
	});

	it('filters by municipality', async () => {
		const page = await list('?municipality=brn');
		expect(names(page)).toEqual(['Beta Hospital']);
	});

	it('combines filters with AND', async () => {
		expect(names(await list('?specialty=pediatrie&municipality=praha')).toSorted()).toEqual([
			'Alpha Clinic',
			'Delta Centre',
		]);
	});

	it('treats percent and underscore in the search as literal characters', async () => {
		expect(names(await list(`?search=${encodeURIComponent('100%')}`))).toEqual(['100% Care']);
		expect(names(await list(`?search=${encodeURIComponent('e_c')}`))).toEqual(['Snake_case Doctors']);
		expect((await list(`?search=${encodeURIComponent('%')}`)).total).toBe(1);
		expect((await list(`?search=${encodeURIComponent('\\')}`)).total).toBe(0);
	});

	it('returns the true total beyond the page and walks every provider once by keyset', async () => {
		const seen: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const page: Awaited<ReturnType<typeof list>> = await list(`?limit=2${cursor ? `&after=${cursor}` : ''}`);
			expect(page.total).toBe(6);
			expect(page.items.length).toBeLessThanOrEqual(2);
			seen.push(...names(page));
			cursor = page.nextCursor;
			pages += 1;
		} while (cursor);
		expect(pages).toBe(3);
		expect(new Set(seen).size).toBe(6);
		expect(seen).toEqual(names(await list()));
	});

	it('keeps the filtered total stable across keyset pages', async () => {
		const first = await list('?specialty=pediatrie&limit=1');
		expect(first.total).toBe(3);
		const second = await list(`?specialty=pediatrie&limit=1&after=${first.nextCursor}`);
		expect(second.total).toBe(3);
		expect(names(second)).not.toEqual(names(first));
	});

	it('serves the provider detail in the public camelCase shape', async () => {
		const response = await fetch(`${base}/directory/providers/${ids.get('Alpha Clinic')}`);
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, any>;
		expect(body).toMatchObject({
			name: 'Alpha Clinic',
			address: { municipality: 'Praha', postalCode: '15006', houseNumber: '84', countryCode: 'CZ' },
			contacts: { phone: '+420 111 222 333', email: null },
			attribution: {
				sourceName: 'NRPZS (ÚZIS ČR)',
				licence: 'CC BY 4.0',
				acknowledgement: {
					creditedTo: 'ÚZIS ČR',
					licence: 'CC BY 4.0',
					noticeUrl: 'https://creativecommons.org/licenses/by/4.0/',
				},
			},
			geo: { latitude: 50.07, longitude: 14.34 },
		});
	});

	it('serves a null acknowledgement for a row stored from a contracts 0.1.0 event', async () => {
		const response = await fetch(`${base}/directory/providers/${ids.get('Beta Hospital')}`);
		const body = (await response.json()) as { attribution: { acknowledgement: unknown } };
		expect(body.attribution.acknowledgement).toBeNull();
	});

	it('answers an unknown uuid and an invalid id with 404, never 500', async () => {
		expect((await fetch(`${base}/directory/providers/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
		expect((await fetch(`${base}/directory/providers/does-not-exist`)).status).toBe(404);
	});

	it('walks all ids for the sitemap in pages', async () => {
		const collected: string[] = [];
		let cursor: string | null = null;
		do {
			const response = await fetch(`${base}/directory/sitemap?limit=4${cursor ? `&after=${cursor}` : ''}`);
			const page = (await response.json()) as { items: { id: string; updatedAt: string }[]; nextCursor: string | null };
			collected.push(...page.items.map((item) => item.id));
			expect(page.items.every((item) => !Number.isNaN(Date.parse(item.updatedAt)))).toBe(true);
			cursor = page.nextCursor;
		} while (cursor);
		expect(new Set(collected)).toEqual(new Set(ids.values()));
	});

	it('uses the trigram indexes for substring search', async () => {
		const client = await pool.connect();
		try {
			// On six rows the planner prefers the (name, id) btree; hide it so the trigram index is the only way.
			await client.query('BEGIN');
			await client.query('DROP INDEX directory_providers_name_id_idx');
			await client.query('SET LOCAL enable_seqscan = off');
			const name = await client.query(`EXPLAIN SELECT id FROM directory_providers WHERE name ILIKE '%hosp%'`);
			expect(name.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain('directory_providers_name_trgm_idx');
			const place = await client.query(
				`EXPLAIN SELECT id FROM directory_providers WHERE (address->>'municipality') ILIKE '%pra%'`,
			);
			expect(place.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain(
				'directory_providers_municipality_trgm_idx',
			);
		} finally {
			await client.query('ROLLBACK');
			client.release();
		}
	});
});
