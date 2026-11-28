import type { AddressInfo } from 'node:net';
import type pg from 'pg';
import { createApiServer } from './server.js';

describe('api HTTP seam', () => {
	it('answers the health check with 200 ok and database up when database is healthy', async () => {
		const mockPool = {
			query: async () => ({ rows: [{ '?column?': 1 }] }),
		} as unknown as pg.Pool;

		const server = createApiServer({ pool: mockPool });
		await new Promise<void>((resolve) => server.listen(0, resolve));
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
		await new Promise<void>((resolve) => server.listen(0, resolve));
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
		await new Promise<void>((resolve) => server.listen(0, resolve));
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
