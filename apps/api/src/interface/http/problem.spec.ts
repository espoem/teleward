import type { AddressInfo } from 'node:net';
import express from 'express';
import { errorHandler } from './problem.js';

async function statusFor(thrown: unknown): Promise<{ status: number; body: unknown; type: string | null }> {
	const app = express();
	app.get('/boom', () => {
		throw thrown;
	});
	app.use(errorHandler);
	const server = app.listen(0, '127.0.0.1');
	await new Promise((resolve) => server.once('listening', resolve));
	try {
		const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/boom`);
		return { status: response.status, body: await response.json(), type: response.headers.get('content-type') };
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

describe('errorHandler', () => {
	it('answers 500 problem+json for a thrown Error without leaking its message', async () => {
		const result = await statusFor(new Error('select * from secrets failed'));
		expect(result.status).toBe(500);
		expect(result.type).toContain('application/problem+json');
		expect(result.body).toEqual({ type: 'about:blank', title: 'Internal Server Error', status: 500 });
	});

	it('answers 500 for thrown non-Error values', async () => {
		for (const thrown of ['boom', 42, { message: 'x' }]) {
			expect((await statusFor(thrown)).status).toBe(500);
		}
	});

	it('keeps an integer error status from 400 to 599', async () => {
		expect((await statusFor({ status: 404 })).status).toBe(404);
		expect((await statusFor({ status: 503 })).status).toBe(503);
	});

	it('maps a non-integer or out-of-range status to 500', async () => {
		for (const status of [404.5, 99, 200, 600, Number.NaN, Infinity, '404']) {
			expect((await statusFor({ status })).status).toBe(500);
		}
	});
});
