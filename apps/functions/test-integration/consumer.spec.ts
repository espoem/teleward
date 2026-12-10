import type { SQSEvent } from 'aws-lambda';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDirectoryConsumer } from '../src/directory-consumer/handler.js';
import { exampleEvent, hash, type Json, versioned, withValue } from '../src/directory-consumer/fixtures.js';
import { startDatabase, type TestDatabase } from './postgres.js';

let database: TestDatabase;
const logged: unknown[] = [];
const consume = () =>
	createDirectoryConsumer(database.pool, { error: (message, fields) => logged.push({ message, ...fields }) });

function sqs(...bodies: unknown[]): SQSEvent {
	return {
		Records: bodies.map((body, index) => ({
			messageId: `m${index}`,
			body: typeof body === 'string' ? body : JSON.stringify(body),
		})) as SQSEvent['Records'],
	};
}

const rows = async () =>
	(await database.pool.query('SELECT * FROM directory_providers ORDER BY natural_key')).rows as Record<
		string,
		unknown
	>[];

beforeAll(async () => {
	database = await startDatabase();
});
afterAll(async () => {
	await database?.stop();
});
beforeEach(async () => {
	await database.pool.query('TRUNCATE directory_providers');
	logged.length = 0;
});

describe('upsert ordering and idempotency against PostgreSQL', () => {
	it('keeps version 3 when an older version 1 arrives afterwards', async () => {
		const result = await consume()(
			sqs(versioned(3, '2026-11-03T10:00:00Z', hash('c')), versioned(1, '2026-11-01T10:00:00Z', hash('a'))),
		);
		expect(result.batchItemFailures).toEqual([]);
		const [row] = await rows();
		expect(row).toMatchObject({ version: 3, name: 'Clinic v3', content_hash: hash('c') });
	});

	it('applies a newer version over an older one', async () => {
		await consume()(
			sqs(versioned(1, '2026-11-01T10:00:00Z', hash('a')), versioned(2, '2026-11-02T10:00:00Z', hash('b'))),
		);
		expect((await rows())[0]).toMatchObject({ version: 2, name: 'Clinic v2' });
	});

	it('treats an exact redelivery as a no-op that does not touch updated_at', async () => {
		const event = versioned(2, '2026-11-02T10:00:00Z', hash('b'));
		await consume()(sqs(event));
		const before = (await rows())[0];
		await new Promise((resolve) => setTimeout(resolve, 20));
		const result = await consume()(sqs(event, event));
		expect(result.batchItemFailures).toEqual([]);
		const after = (await rows())[0];
		expect(after).toEqual(before);
	});

	it('converges on one winner for equal versions whatever the arrival order', async () => {
		const early = versioned(2, '2026-11-02T10:00:00Z', hash('b'), 'Early');
		const late = versioned(2, '2026-11-02T11:00:00Z', hash('a'), 'Late');
		await consume()(sqs(early, late));
		const forward = (await rows())[0]?.name;
		await database.pool.query('TRUNCATE directory_providers');
		await consume()(sqs(late, early));
		expect(forward).toBe('Late');
		expect((await rows())[0]?.name).toBe('Late');
	});

	it('breaks a version and time tie by content hash, in either order', async () => {
		const a = versioned(2, '2026-11-02T10:00:00Z', hash('a'), 'A');
		const b = versioned(2, '2026-11-02T10:00:00Z', hash('b'), 'B');
		await consume()(sqs(a, b));
		const first = (await rows())[0]?.name;
		await database.pool.query('TRUNCATE directory_providers');
		await consume()(sqs(b, a));
		expect(first).toBe('B');
		expect((await rows())[0]?.name).toBe('B');
	});
});

describe('source acknowledgement (contracts 0.2.0)', () => {
	it('stores the CC BY 4.0 notice beside the attribution', async () => {
		await consume()(sqs(exampleEvent('vfn-praha.json')));
		const [row] = await rows();
		expect(row?.attribution).toMatchObject({
			licence: 'CC BY 4.0',
			acknowledgement: {
				source: 'nrpzs',
				licence: 'CC BY 4.0',
				notice_url: 'https://creativecommons.org/licenses/by/4.0/',
				credited_to: 'ÚZIS ČR',
			},
		});
	});

	it('stores a minimal contracts 0.1.0 event, with no contacts and a null notice', async () => {
		const result = await consume()(sqs(exampleEvent('fn-motol-minimal.json')));
		expect(result.batchItemFailures).toEqual([]);
		const [row] = await rows();
		expect(row?.contacts).toEqual({});
		expect(row?.attribution).toMatchObject({ acknowledgement: null });
	});
});

describe('batch failure reporting', () => {
	it('reports only the poison record and still stores the good ones around it', async () => {
		const good1 = versioned(1, '2026-11-01T10:00:00Z', hash('a'));
		const good2 = withValue(
			'data.natural_key',
			'nrpzs:00064203:2000000000',
			versioned(1, '2026-11-01T10:00:00Z', hash('d')),
		);
		const result = await consume()(sqs(good1, '{not json', good2));
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'm1' }]);
		expect(await rows()).toHaveLength(2);
		expect(JSON.stringify(logged)).not.toContain('not json');
	});

	it('reports a database failure for the record instead of throwing the whole batch', async () => {
		const broken = { query: () => Promise.reject(new Error('connection refused to postgres://u:secret@db')) };
		const result = await createDirectoryConsumer(broken, { error: (m, f) => logged.push({ m, ...f }) })(
			sqs(exampleEvent(), exampleEvent()),
		);
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'm0' }, { itemIdentifier: 'm1' }]);
		expect(JSON.stringify(logged)).not.toContain('secret');
	});
});

describe('hostile events against the whole consumer', () => {
	const rejected: [string, string, unknown][] = [
		['ico all zero', 'data.provider.ico', '00000000'],
		['whitespace-only id', 'id', '   '],
		['impossible event time', 'time', '2026-99-99T99:99:99Z'],
		['version above int4', 'data.version', 2_147_483_648],
		['name with a C1 control', 'data.provider.name', 'x\x85y'],
		['website with a javascript scheme', 'data.provider.contacts', { website: 'javascript:alert(1)' }],
	];
	it.each(rejected)('rejects %s and stores nothing', async (_label, path, value) => {
		const result = await consume()(sqs(withValue(path, value)));
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'm0' }]);
		expect(await rows()).toEqual([]);
	});

	it('ignores an unknown field instead of storing it', async () => {
		const event: Json = withValue('data.provider.surprise', 'injected');
		await consume()(sqs(event));
		const [row] = await rows();
		expect(row).toBeDefined();
		expect(JSON.stringify(row)).not.toContain('injected');
	});

	it('ignores an unknown field inside the acknowledgement instead of storing it', async () => {
		await consume()(sqs(withValue('data.acknowledgement.surprise', 'injected')));
		const [row] = await rows();
		expect(row).toBeDefined();
		expect(JSON.stringify(row)).not.toContain('injected');
	});

	it('stores a script-breaking name verbatim: it is data, escaped on output', async () => {
		const name = 'X</script><script>alert(1)</script>';
		await consume()(sqs(withValue('data.provider.name', name)));
		expect((await rows())[0]?.name).toBe(name);
	});
});
