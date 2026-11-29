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

describe('directory HTTP seam', () => {
	it('lists providers from the read model', async () => {
		const mockPool = {
			query: async () => ({
				rows: [
					{
						id: '11111111-1111-1111-1111-111111111111',
						natural_key: 'nrpzs:12345678:ABC',
						version: 1,
						content_hash: 'sha256:' + '0'.repeat(64),
						ico: '12345678',
						place_of_care_id: 'ABC',
						name: 'Test Clinic',
						legal_name: null,
						provider_type: 'ambulance',
						specialties: ['general'],
						care_forms: [],
						address: {
							region: 'R',
							district: 'D',
							municipality: 'M',
							postal_code: '12345',
							street: null,
							house_number: null,
							country_code: 'CZ',
						},
						geo: null,
						contacts: { phone: null, email: null, website: null },
						attribution: {
							source_name: 'NRPZS',
							source_url: null,
							licence: 'CC BY 4.0',
							retrieved_at: '2026-01-01T00:00:00Z',
						},
					},
				],
				rowCount: 1,
			}),
		} as unknown as pg.Pool;

		const server = createApiServer({ pool: mockPool });
		await new Promise<void>((resolve) => server.listen(0, resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		try {
			const response = await fetch(`${base}/directory/providers`);
			expect(response.status).toBe(200);
			const body = (await response.json()) as { items: unknown[]; total: number };
			expect(body.total).toBe(1);
			expect(body.items).toHaveLength(1);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it('returns 404 for an unknown provider', async () => {
		const mockPool = {
			query: async () => ({ rows: [], rowCount: 0 }),
		} as unknown as pg.Pool;

		const server = createApiServer({ pool: mockPool });
		await new Promise<void>((resolve) => server.listen(0, resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		try {
			const response = await fetch(`${base}/directory/providers/does-not-exist`);
			expect(response.status).toBe(404);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
