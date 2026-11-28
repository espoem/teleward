import type { AddressInfo } from 'node:net';
import { createApiServer } from './server.js';

describe('api HTTP seam', () => {
	const server = createApiServer();
	let base = '';

	beforeAll(async () => {
		await new Promise<void>((resolve) => server.listen(0, resolve));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

	it('answers the health check', async () => {
		const response = await fetch(`${base}/health`);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: 'ok' });
	});

	it('answers unknown paths with an RFC 9457 problem', async () => {
		const response = await fetch(`${base}/nope`);
		expect(response.status).toBe(404);
		expect(response.headers.get('content-type')).toBe('application/problem+json');
		expect(await response.json()).toEqual({ type: 'about:blank', title: 'Not Found', status: 404 });
	});
});
