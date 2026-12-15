import type { AddressInfo } from 'node:net';
import type pg from 'pg';
import { createApiServer } from './server.js';

describe('api HTTP seam', () => {
	it('answers the health check with 200 ok and database up when database is healthy', async () => {
		const mockPool = {
			query: async () => ({ rows: [{ '?column?': 1 }] }),
		} as unknown as pg.Pool;

		const server = createApiServer({ pool: mockPool });
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		try {
			const response = await fetch(`${base}/health`);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ status: 'ok', database: 'up' });
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it('answers the health check with 503 degraded and database down when database is down', async () => {
		const mockPool = {
			query: async () => {
				throw new Error('Connection refused');
			},
		} as unknown as pg.Pool;

		const server = createApiServer({ pool: mockPool });
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		try {
			const response = await fetch(`${base}/health`);
			expect(response.status).toBe(503);
			expect(await response.json()).toEqual({ status: 'degraded', database: 'down' });
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it('answers unknown paths with an RFC 9457 problem', async () => {
		const mockPool = {
			query: async () => ({ rows: [] }),
		} as unknown as pg.Pool;

		const server = createApiServer({ pool: mockPool });
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		try {
			const response = await fetch(`${base}/nope`);
			expect(response.status).toBe(404);
			expect(response.headers.get('content-type')).toContain('application/problem+json');
			expect(await response.json()).toEqual({
				type: 'about:blank',
				title: 'Not Found',
				status: 404,
			});
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});

async function withServer<T>(options: Parameters<typeof createApiServer>[0], run: (base: string) => Promise<T>) {
	const server = createApiServer(options);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}

describe('directory HTTP guards (no database needed)', () => {
	const failingPool = {
		query: async () => {
			throw new Error('the database must not be reached');
		},
	} as unknown as pg.Pool;

	it.each(['/directory/providers', '/directory/sitemap', '/directory/providers/11111111-1111-4111-8111-111111111111'])(
		'rate limits %s with a 429 problem after the configured requests',
		async (path) => {
			await withServer({ pool: failingPool, directoryRateLimitPerMinute: 2 }, async (base) => {
				const statuses: number[] = [];
				for (let index = 0; index < 4; index += 1) statuses.push((await fetch(`${base}${path}`)).status);
				expect(statuses.slice(2)).toEqual([429, 429]);
				expect(statuses.slice(0, 2)).not.toContain(429);
			});
		},
	);

	it('answers an id that is not a uuid with 404 before it reaches the database', async () => {
		await withServer({ pool: failingPool }, async (base) => {
			const response = await fetch(`${base}/directory/providers/does-not-exist`);
			expect(response.status).toBe(404);
			expect(response.headers.get('content-type')).toContain('application/problem+json');
		});
	});

	it.each([
		['a search longer than 100 characters', `search=${'a'.repeat(101)}`],
		['a repeated search parameter', 'search=a&search=b'],
		['a C0 control in the search', 'search=%01'],
		['a DEL in the municipality', 'municipality=a%7Fb'],
		['a C1 control (NEL) in the specialty', 'specialty=a%C2%85b'],
		['a trailing newline in the search', 'search=abc%0A'],
		['a whitespace-only search', 'search=%20%20'],
		['a whitespace-only specialty', 'specialty=%09'],
		['a non-numeric limit', 'limit=abc'],
		['a five digit limit', 'limit=10000'],
		['a cursor that is not base64url', 'after=%00%01'],
		['a cursor that decodes to the wrong shape', `after=${Buffer.from('{"a":1}').toString('base64url')}`],
	])('rejects %s with 400 before it reaches the database', async (_label, query) => {
		await withServer({ pool: failingPool }, async (base) => {
			expect((await fetch(`${base}/directory/providers?${query}`)).status).toBe(400);
		});
	});

	it('does not leak a database error to the client', async () => {
		await withServer({ pool: failingPool }, async (base) => {
			const response = await fetch(`${base}/directory/providers`);
			expect(response.status).toBe(500);
			expect(JSON.stringify(await response.json())).not.toContain('database must not');
		});
	});

	it('sets baseline security headers and omits x-powered-by', async () => {
		await withServer({ pool: failingPool }, async (base) => {
			const response = await fetch(`${base}/health`);
			expect(response.headers.get('x-content-type-options')).toBe('nosniff');
			expect(response.headers.get('referrer-policy')).toBe('no-referrer');
			expect(response.headers.get('x-frame-options')).toBe('DENY');
			expect(response.headers.get('x-powered-by')).toBeNull();
		});
	});
});
