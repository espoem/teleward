import { EventEmitter } from 'node:events';
import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createPgNotifier } from './pg-notifier.js';

class FakePoolClient extends EventEmitter {
	readonly queries: string[] = [];
	released = 0;
	releasedWithError: Error | undefined;

	async query(sql: string): Promise<void> {
		this.queries.push(sql);
	}

	release(err?: Error): void {
		this.released += 1;
		this.releasedWithError = err;
	}
}

function fakePool() {
	const clients: FakePoolClient[] = [];
	const connect = vi.fn<() => Promise<PoolClient>>(async () => {
		const client = new FakePoolClient();
		clients.push(client);
		return client as unknown as PoolClient;
	});
	return { pool: { connect }, clients, connect };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('createPgNotifier', () => {
	it('shares one PoolClient across channels and scopes, and releases it when the last subscriber leaves', async () => {
		const { pool, clients, connect } = fakePool();
		const notifier = createPgNotifier(pool);

		const icu1 = vi.fn<() => void>();
		const icu2 = vi.fn<() => void>();
		const wr1 = vi.fn<() => void>();
		const unsub1 = notifier.subscribe('teleward_ward_events', 'icu-1', icu1);
		const unsub2 = notifier.subscribe('teleward_ward_events', 'icu-2', icu2);
		const unsub3 = notifier.subscribe('teleward_waiting_room_events', 'icu-1', wr1);
		await flush();

		expect(connect).toHaveBeenCalledTimes(1);
		expect(clients[0]!.queries).toEqual(['LISTEN teleward_ward_events', 'LISTEN teleward_waiting_room_events']);
		// Initial LISTEN completion wakes subscribers once to drain any pre-LISTEN commits.
		expect(icu1).toHaveBeenCalledTimes(1);
		expect(icu2).toHaveBeenCalledTimes(1);
		expect(wr1).toHaveBeenCalledTimes(1);

		// Scoped notification hits only matching (channel, scope).
		clients[0]!.emit('notification', { channel: 'teleward_ward_events', payload: 'icu-1' });
		expect(icu1).toHaveBeenCalledTimes(2);
		expect(icu2).toHaveBeenCalledTimes(1);
		expect(wr1).toHaveBeenCalledTimes(1);

		// Empty payload notifies all scopes on that channel.
		clients[0]!.emit('notification', { channel: 'teleward_ward_events', payload: '' });
		expect(icu1).toHaveBeenCalledTimes(3);
		expect(icu2).toHaveBeenCalledTimes(2);
		expect(wr1).toHaveBeenCalledTimes(1);

		unsub1();
		unsub2();
		await flush();
		expect(clients[0]!.released).toBe(0);

		unsub3();
		await flush();
		expect(clients[0]!.queries).toContain('UNLISTEN *');
		expect(clients[0]!.released).toBe(1);
		expect(clients[0]!.releasedWithError).toBeUndefined();
	});

	it('reconnects after a connection error, re-issues LISTEN, and wakes active subscribers', async () => {
		vi.useFakeTimers();
		try {
			const { pool, clients, connect } = fakePool();
			const notifier = createPgNotifier(pool);
			const cb = vi.fn<() => void>();
			const unsub = notifier.subscribe('teleward_ward_events', 'icu-1', cb);
			await vi.advanceTimersByTimeAsync(0);
			expect(connect).toHaveBeenCalledTimes(1);
			expect(cb).toHaveBeenCalledTimes(1);

			clients[0]!.emit('error', new Error('connection reset'));
			await vi.advanceTimersByTimeAsync(0);
			expect(clients[0]!.released).toBe(1);
			expect(clients[0]!.releasedWithError).toBeInstanceOf(Error);

			await vi.advanceTimersByTimeAsync(200);
			expect(connect).toHaveBeenCalledTimes(2);
			expect(clients[1]!.queries).toEqual(['LISTEN teleward_ward_events']);
			// Reconnect catch-up wakeup fires.
			expect(cb).toHaveBeenCalledTimes(2);

			unsub();
			await notifier.close();
		} finally {
			vi.useRealTimers();
		}
	});

	it('rejects invalid SQL channel names', () => {
		const { pool } = fakePool();
		const notifier = createPgNotifier(pool);
		expect(() => notifier.subscribe('bad; DROP TABLE x', 'icu-1', () => undefined)).toThrow('Invalid LISTEN channel');
	});
});
