import type { Server } from 'node:http';
import type pg from 'pg';

export interface ShutdownHooks {
	/** Cancels startup work still running (the migration run), so a signal during startup does not wait for it. */
	abortStartup?: () => void;
	/** Ends long-lived responses (SSE) that would otherwise hold `server.close` open. */
	endStreams?: () => void;
	/** Runs after the server drained and before the pool closes, for work that still uses the database (the relay). */
	beforePoolClose?: () => Promise<void>;
}

/**
 * One idempotent shutdown path: cancel startup work, stop accepting requests, end the SSE streams, finish in-flight ones, stop the outbox
 * relay, close the pool, then call `onDrained` (which lets telemetry flush last). Later calls, from a second signal
 * or a failed start, do nothing.
 */
export function createShutdown(
	server: Server,
	pool: pg.Pool,
	onDrained: () => void,
	{ abortStartup, endStreams, beforePoolClose }: ShutdownHooks = {},
): () => void {
	let started = false;
	return () => {
		if (started) return;
		started = true;
		abortStartup?.();
		server.close(() => {
			Promise.resolve(beforePoolClose?.())
				.catch((error: unknown) => console.error('shutdown hook failed:', error))
				.then(() => pool.end())
				.catch((error: unknown) => console.error('database pool close failed:', error))
				.finally(onDrained);
		});
		// After close(): streams opened in the meantime are impossible, and the open ones end now.
		endStreams?.();
	};
}
