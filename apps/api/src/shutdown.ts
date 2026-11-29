import type { Server } from 'node:http';
import type pg from 'pg';

/**
 * One idempotent shutdown path: stop accepting requests, finish in-flight ones, close the pool, then call
 * `onDrained` (which lets telemetry flush last). Later calls, from a second signal or a failed start, do nothing.
 */
export function createShutdown(server: Server, pool: pg.Pool, onDrained: () => void): () => void {
	let started = false;
	return () => {
		if (started) return;
		started = true;
		server.close(() => {
			pool
				.end()
				.catch((error: unknown) => console.error('database pool close failed:', error))
				.finally(onDrained);
		});
	};
}
