import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Request, Response } from 'express';
import * as z from 'zod/mini';
import { parseEventId, RESET_EVENT } from '@teleward/monitoring-protocol';
import { startConnectionSpan } from '@teleward/runtime/trace';
import { sendProblem } from '../http/problem.js';

/**
 * The one Server-Sent Events engine (WHATWG SSE) of the api. A log is a durable, per-scope numbered list of events
 * (the Ward events of a Station, the WaitingRoom events of a Station). Each message's `id` is the event's sequence
 * number in its scope, so a client that reconnects with `Last-Event-ID` is replayed exactly what it missed.
 *
 * - Delivery: every stream tails its log by sequence number, so replay and live delivery are one code path, and an
 *   event committed by any api task reaches every client within one poll.
 * - Heartbeats: an SSE comment at most `heartbeatMs` apart, under the ALB's 60 s idle timeout.
 * - Replay window: events older than `replayWindowMs`, or more than `maxReplay` of them, are not replayed. The
 *   client gets a `reset` event instead and reloads its state.
 * - Lifetime: a stream ends after `maxStreamMs`, so a token cannot outlive its expiry by more than that.
 * - Caps: each stream names a `group` (the Ward feed, the WaitingRoom's clinicians, its patients) and a group fills
 *   only its own cap, so a flood of one audience never keeps another out.
 * - Auth, the rate limit and the scope belong to the route that calls `serve`; the rate limiter runs before auth.
 */
const SseOptions = z.object({
	/** Milliseconds between heartbeats, at most 15 000 so a quiet stream never meets the 60 s idle timeout. */
	heartbeatMs: z.prefault(z.int().check(z.minimum(10), z.maximum(15_000)), 15_000),
	pollMs: z.prefault(z.int().check(z.minimum(10), z.maximum(5000)), 500),
	replayWindowMs: z.prefault(z.int().check(z.minimum(1000), z.maximum(86_400_000)), 3_600_000),
	maxReplay: z.prefault(z.int().check(z.minimum(1), z.maximum(5000)), 500),
	/** The cap on open streams of one `group`; every group has its own. */
	maxStreams: z.prefault(z.int().check(z.minimum(1), z.maximum(10_000)), 200),
	maxStreamMs: z.prefault(z.int().check(z.minimum(1000), z.maximum(3_600_000)), 900_000),
});
export type SseOptions = z.input<typeof SseOptions>;

/** A client that does not read for this long is dropped instead of buffering without bound. */
const WRITE_TIMEOUT_MS = 30_000;
const BATCH = 100;
const RECONNECT_MS = 3000;

export interface LoggedEvent {
	seq: number;
	eventType: string;
	payload: unknown;
}

/** A durable, numbered event log. Sequence numbers of one scope start at 1 and have no gaps. */
export interface EventLog {
	/** The newest sequence number of a scope, `0` before its first event. */
	latestSeq(scope: string): Promise<number>;
	/** Events after `after` in sequence order. `since` drops events older than the replay window. */
	eventsAfter(scope: string, after: number, options: { limit: number; since?: Date }): Promise<LoggedEvent[]>;
	/**
	 * Optional push wakeup for new events in `scope` (for example PostgreSQL `LISTEN/NOTIFY`). When provided, the hub
	 * wakes immediately on notification instead of polling every `pollMs`, keeping idle DB load at 0 QPS while still
	 * writing heartbeats every `heartbeatMs`. Returns an unsubscribe function.
	 */
	subscribe?(scope: string, onNotify: () => void): () => void;
}

export interface StreamTarget {
	log: EventLog;
	scope: string;
	/** The audience this stream counts against: the cap on open streams applies to each group on its own. */
	group: string;
	/**
	 * What a client may see of a logged event, or `undefined` to skip it. The default sends the event as stored. A
	 * route that serves a narrower audience projects here, so the stored data never has to be filtered by the client.
	 */
	present?: (event: LoggedEvent) => { event: string; data: unknown } | undefined;
}

export interface StreamHub {
	/**
	 * Answers an authorized request with a stream of `target`. Reads `Last-Event-ID`, enforces the cap of the target's
	 * group and ends the response itself.
	 */
	serve(req: Request, res: Response, target: StreamTarget): Promise<void>;
	/** Ends every open stream; clients reconnect with `Last-Event-ID`. Part of graceful shutdown. */
	endAll(): void;
}

type Config = z.output<typeof SseOptions>;

export function createStreamHub(options: SseOptions = {}): StreamHub {
	const config = z.parse(SseOptions, options);
	const open = new Map<string, Set<AbortController>>();

	async function serve(req: Request, res: Response, target: StreamTarget): Promise<void> {
		const header = req.get('last-event-id');
		const after = header === undefined ? undefined : parseEventId(header);
		if (header !== undefined && after === undefined) {
			return sendProblem(res, 400, 'Last-Event-ID must be a sequence number this api sent.');
		}
		const group = open.get(target.group) ?? new Set<AbortController>();
		if (group.size >= config.maxStreams) {
			res.set('retry-after', '5');
			return sendProblem(res, 503, 'Too many open streams.');
		}

		const controller = new AbortController();
		group.add(controller);
		open.set(target.group, group);
		res.on('close', () => controller.abort());
		// One span for the life of the stream, in the trace of the browser action that opened it when the request
		// carries a valid `traceparent` (otherwise a trace of its own).
		const span = startConnectionSpan('teleward-api', 'sse.stream', req.get('traceparent'), {
			'teleward.sse.group': target.group,
			'teleward.sse.resumed': after !== undefined,
		});
		const timeout = setTimeout(() => controller.abort(), config.maxStreamMs);
		try {
			// A first connection starts at the newest event. That event is read before the headers go out, so a client
			// that has the 200 knows every later event reaches it; read after, an event between the two would be lost.
			const newest = after === undefined ? await target.log.latestSeq(target.scope) : undefined;
			res.status(200).set({
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-store',
				'X-Accel-Buffering': 'no',
			});
			res.flushHeaders();
			await stream(config, target, after, newest, res, controller.signal);
		} catch (error) {
			// An aborted stream is the normal end; anything else ends this stream only, and the client reconnects.
			if (!controller.signal.aborted) console.error('SSE stream failed; the client will reconnect.', error);
			if (!res.headersSent) sendProblem(res, 503, 'The stream is unavailable. Retry shortly.');
		} finally {
			clearTimeout(timeout);
			span.end();
			group.delete(controller);
			if (group.size === 0) open.delete(target.group);
			res.end();
		}
	}

	return {
		serve,
		endAll() {
			for (const group of open.values()) for (const controller of group) controller.abort();
		},
	};
}

const frame = (seq: number, event: string, data: unknown): string =>
	`id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

async function stream(
	config: Config,
	{ log, scope, present }: StreamTarget,
	after: number | undefined,
	newest: number | undefined,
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
	// Subscribe before the first tail read so any event committed after `newest` or `replayStart` wakes us immediately.
	let dirty = true;
	let wakeup: (() => void) | undefined;
	const wake = () => {
		dirty = true;
		const resolve = wakeup;
		wakeup = undefined;
		resolve?.();
	};
	const unsubscribe = log.subscribe?.(scope, wake);

	try {
		// A first connection starts at the newest event (the client loads its state first); a reconnection resumes.
		let cursor = after === undefined ? (newest ?? 0) : await replayStart(log, config, scope, after, write);

		while (!signal.aborted) {
			// In push mode (`subscribe` present), query only when dirty; idle heartbeat ticks do not hit the database.
			if (dirty || !unsubscribe) {
				dirty = false;
				// The replay window bounds the tail too: an event stamped before it that appears late is not delivered.
				const since = new Date(Date.now() - config.replayWindowMs);
				const events = await log.eventsAfter(scope, cursor, { limit: BATCH, since });
				for (const event of events) {
					const shown = present ? present(event) : { event: event.eventType, data: event.payload };
					if (shown) await write(frame(event.seq, shown.event, shown.data));
					cursor = event.seq;
				}
				if (events.length === BATCH || dirty) continue;
			}
			if (Date.now() - lastWrite >= config.heartbeatMs) await write(': heartbeat\n\n');
			const untilHeartbeat = Math.max(0, config.heartbeatMs - (Date.now() - lastWrite));
			if (unsubscribe) {
				await waitForNotification(
					untilHeartbeat,
					signal,
					() => dirty,
					(resolve) => {
						wakeup = resolve;
					},
				);
			} else {
				await sleep(Math.min(config.pollMs, untilHeartbeat), undefined, { signal });
			}
		}
	} finally {
		wakeup = undefined;
		unsubscribe?.();
	}
}

/** Sleeps until `timeoutMs` elapses, `isDirty()` becomes true via `setWakeup`, or `signal` aborts. */
async function waitForNotification(
	timeoutMs: number,
	signal: AbortSignal,
	isDirty: () => boolean,
	setWakeup: (resolve: (() => void) | undefined) => void,
): Promise<void> {
	if (signal.aborted || isDirty()) return;
	await new Promise<void>((resolve, reject) => {
		const done = () => {
			clearTimeout(timer);
			setWakeup(undefined);
			signal.removeEventListener('abort', onAbort);
			resolve();
		};
		const onAbort = () => {
			clearTimeout(timer);
			setWakeup(undefined);
			reject(signal.reason);
		};
		const timer = setTimeout(done, timeoutMs);
		signal.addEventListener('abort', onAbort, { once: true });
		setWakeup(done);
	});
}

/**
 * Where the tail starts for a client that sent `Last-Event-ID`. Inside the replay window that is the id itself.
 * When events were lost to the window, the client is told with a `reset` event whose id is the position it can
 * resume from, and the tail starts there.
 */
async function replayStart(
	log: EventLog,
	config: Config,
	scope: string,
	after: number,
	write: (chunk: string) => Promise<void>,
): Promise<number> {
	const latest = await log.latestSeq(scope);
	// A client ahead of the log (the database was restored) cannot resume: it starts over from the newest event.
	if (after > latest) return resetAt(latest, write);
	if (after === latest) return after;
	const window = await log.eventsAfter(scope, after, {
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
