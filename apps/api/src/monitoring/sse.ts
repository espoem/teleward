import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Express, Request, RequestHandler, Response } from 'express';
import type pg from 'pg';
import * as z from 'zod/mini';
import type { AccessTokenVerifier } from '@teleward/identity';
import { parseEventId, RESET_EVENT, StationId } from '@teleward/monitoring-protocol';
import { createDatabase, type Database } from '../infrastructure/persistence/database.js';
import { sendProblem } from '../interface/http/problem.js';
import { accessTokenOf } from '../interface/http/compartment.js';
import { requireScope } from '../interface/http/require-scope.js';
import { latestSeq, wardEventsAfter } from './ward-events.js';

/**
 * Server-Sent Events for one Station (WHATWG SSE). Each message's `id` is the Ward event's sequence number in the
 * Station's durable log, so a client that reconnects with `Last-Event-ID` is replayed exactly what it missed.
 *
 * - Auth: `Authorization: Bearer` with `user/*.read` and membership of the Station, never a URL token. The rate limiter runs before it (`preAuth`).
 * - Delivery: every stream tails the log by sequence number, so replay and live delivery are one code path, and an
 *   event committed by any api task reaches every client within one poll.
 * - Heartbeats: an SSE comment at most `heartbeatMs` apart, under the ALB's 60 s idle timeout.
 * - Replay window: events older than `replayWindowMs`, or more than `maxReplay` of them, are not replayed. The
 *   client gets a `reset` event instead and refetches its Alerts over GraphQL.
 * - Lifetime: a stream ends after `maxStreamMs`, so a token cannot outlive its expiry by more than that.
 */
const SseOptions = z.object({
	/** Seconds between heartbeats, at most 15 so a quiet stream never meets the 60 s idle timeout. */
	heartbeatMs: z.prefault(z.int().check(z.minimum(10), z.maximum(15_000)), 15_000),
	pollMs: z.prefault(z.int().check(z.minimum(10), z.maximum(5000)), 500),
	replayWindowMs: z.prefault(z.int().check(z.minimum(1000), z.maximum(86_400_000)), 3_600_000),
	maxReplay: z.prefault(z.int().check(z.minimum(1), z.maximum(5000)), 500),
	maxStreams: z.prefault(z.int().check(z.minimum(1), z.maximum(10_000)), 200),
	maxStreamMs: z.prefault(z.int().check(z.minimum(1000), z.maximum(3_600_000)), 900_000),
});
export type SseOptions = z.input<typeof SseOptions>;

/** A client that does not read for this long is dropped instead of buffering without bound. */
const WRITE_TIMEOUT_MS = 30_000;
const BATCH = 100;
const RECONNECT_MS = 3000;

export interface WardStreams {
	/** Ends every open stream; clients reconnect with `Last-Event-ID`. Part of graceful shutdown. */
	endAll(): void;
}

export function registerSseRoutes(
	app: Express,
	pool: pg.Pool,
	accessTokens: AccessTokenVerifier,
	preAuth: readonly RequestHandler[],
	options: SseOptions = {},
): WardStreams {
	const config = z.parse(SseOptions, options);
	const db = createDatabase(pool);
	const open = new Set<AbortController>();

	async function handler(req: Request, res: Response): Promise<void> {
		const station = StationId.safeParse(req.params['stationId']);
		if (!station.success) return sendProblem(res, 404);
		// Membership comes from the token's `station-<slug>` groups; no group, no stream.
		if (!accessTokenOf(res).stations.has(station.data)) {
			return sendProblem(res, 403, 'The access token grants no access to this Station.');
		}
		const header = req.get('last-event-id');
		const after = header === undefined ? undefined : parseEventId(header);
		if (header !== undefined && after === undefined) {
			return sendProblem(res, 400, 'Last-Event-ID must be a sequence number this api sent.');
		}
		if (open.size >= config.maxStreams) {
			res.set('retry-after', '5');
			return sendProblem(res, 503, 'Too many open streams.');
		}

		const controller = new AbortController();
		open.add(controller);
		res.on('close', () => controller.abort());
		const timeout = setTimeout(() => controller.abort(), config.maxStreamMs);
		res.status(200).set({
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-store',
			'X-Accel-Buffering': 'no',
		});
		res.flushHeaders();
		try {
			await stream(db, config, station.data, after, res, controller.signal);
		} catch (error) {
			// An aborted stream is the normal end; anything else ends this stream only, and the client reconnects.
			if (!controller.signal.aborted) console.error('SSE stream failed; the client will reconnect.', error);
		} finally {
			clearTimeout(timeout);
			open.delete(controller);
			res.end();
		}
	}

	app.get('/stations/:stationId/events', ...preAuth, requireScope(accessTokens, 'user/*.read'), handler);
	return {
		endAll() {
			for (const controller of open) controller.abort();
		},
	};
}

type Config = z.output<typeof SseOptions>;

async function stream(
	db: Database,
	config: Config,
	stationId: string,
	after: number | undefined,
	res: Response,
	signal: AbortSignal,
): Promise<void> {
	let lastWrite = Date.now();
	const write = async (chunk: string) => {
		if (!res.write(chunk)) {
			await once(res, 'drain', { signal: AbortSignal.any([signal, AbortSignal.timeout(WRITE_TIMEOUT_MS)]) });
		}
		lastWrite = Date.now();
	};

	await write(`retry: ${RECONNECT_MS}\n\n`);
	// A first connection starts at the newest event (the client loads the Alerts over GraphQL); a reconnection resumes.
	let cursor =
		after === undefined ? await latestSeq(db, stationId) : await replayStart(db, config, stationId, after, write);

	while (!signal.aborted) {
		// The replay window bounds the tail too: an event stamped before it that appears late is not delivered.
		const since = new Date(Date.now() - config.replayWindowMs);
		const events = await wardEventsAfter(db, stationId, cursor, { limit: BATCH, since });
		for (const event of events) {
			await write(`id: ${event.seq}\nevent: ${event.eventType}\ndata: ${JSON.stringify(event.payload)}\n\n`);
			cursor = event.seq;
		}
		if (events.length === BATCH) continue;
		if (Date.now() - lastWrite >= config.heartbeatMs) await write(': heartbeat\n\n');
		const untilHeartbeat = Math.max(0, config.heartbeatMs - (Date.now() - lastWrite));
		await sleep(Math.min(config.pollMs, untilHeartbeat), undefined, { signal });
	}
}

/**
 * Where the tail starts for a client that sent `Last-Event-ID`. Inside the replay window that is the id itself.
 * When events were lost to the window, the client is told with a `reset` event whose id is the position it can
 * resume from, and the tail starts there.
 */
async function replayStart(
	db: Database,
	config: Config,
	stationId: string,
	after: number,
	write: (chunk: string) => Promise<void>,
): Promise<number> {
	const latest = await latestSeq(db, stationId);
	// A client ahead of the log (the database was restored) cannot resume: it starts over from the newest event.
	if (after > latest) return resetAt(latest, write);
	if (after === latest) return after;
	const window = await wardEventsAfter(db, stationId, after, {
		limit: config.maxReplay + 1,
		since: new Date(Date.now() - config.replayWindowMs),
	});
	const first = window[0]?.seq;
	if (window.length > config.maxReplay) return resetAt(latest, write);
	if (first === undefined) return resetAt(latest, write);
	return first === after + 1 ? after : resetAt(first - 1, write);
}

async function resetAt(seq: number, write: (chunk: string) => Promise<void>): Promise<number> {
	await write(`id: ${seq}\nevent: ${RESET_EVENT}\ndata: {"reason":"replay-window"}\n\n`);
	return seq;
}
