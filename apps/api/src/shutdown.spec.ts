import type { Server } from 'node:http';
import type pg from 'pg';
import { createShutdown } from './shutdown.js';

describe('createShutdown', () => {
	it('closes the server and pool once however often it is called, then reports drained', async () => {
		let closed = 0;
		let ended = 0;
		const server = { close: (done: () => void) => (closed++, done()) } as unknown as Server;
		const pool = { end: async () => void ended++ } as unknown as pg.Pool;
		const drained = new Promise<void>((resolve) => {
			const shutdown = createShutdown(server, pool, resolve);
			shutdown();
			shutdown();
			shutdown();
		});
		await drained;
		expect({ closed, ended }).toEqual({ closed: 1, ended: 1 });
	});

	it('cancels startup work first, once, so a migration that waits for the lock does not keep the process alive', async () => {
		const order: string[] = [];
		const server = { close: (done: () => void) => (order.push('close'), done()) } as unknown as Server;
		const pool = { end: async () => void order.push('pool') } as unknown as pg.Pool;
		await new Promise<void>((resolve) => {
			const shutdown = createShutdown(server, pool, resolve, { abortStartup: () => order.push('abort') });
			shutdown();
			shutdown();
		});
		expect(order).toEqual(['abort', 'close', 'pool']);
	});
});
