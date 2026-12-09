import {
	EventBridgeClient,
	PutEventsCommand,
	type EventBridgeClientConfig,
	type PutEventsRequestEntry,
} from '@aws-sdk/client-eventbridge';
import {
	context,
	propagation,
	ROOT_CONTEXT,
	SpanKind,
	SpanStatusCode,
	trace,
	type Span,
	metrics,
} from '@opentelemetry/api';
import { and, asc, eq, inArray, isNull, lt, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { setTimeout as sleep } from 'node:timers/promises';
import { Traceparent } from '@teleward/monitoring-protocol';
import * as z from 'zod/mini';
import type { Database } from '../persistence/database.js';
import { outbox } from '../persistence/schema.js';

/** EventBridge accepts at most 10 entries in one PutEvents call. */
export const MAX_BATCH = 10;
/**
 * A row EventBridge rejected this often, with an error that retrying cannot fix, is parked: it is no longer picked,
 * and the later events of its own aggregate wait behind it (their order must not break). Every other aggregate
 * is unaffected. Outages and throttling never count: they say nothing about the row.
 */
export const MAX_ATTEMPTS = 20;
/** Entry error codes that mean EventBridge is unwell or busy, not that the entry is wrong. */
const TRANSIENT_ENTRY_ERRORS: ReadonlySet<string> = new Set(['InternalFailure', 'ThrottlingException']);
/** EventBridge rejects a `Time` older than about seven days; stay an hour inside it. */
const MAX_EVENT_TIME_AGE_MS = 7 * 24 * 3_600_000 - 3_600_000;
/** The EventBridge `source` of every event this api publishes; rules match on it. */
export const EVENT_SOURCE = 'teleward.monitoring';

/**
 * The EventBridge client of the relay. Its socket timeouts bound every PutEvents call, so a blackholed connection
 * ends the batch instead of holding the transaction (and a graceful shutdown) forever.
 */
export function createRelayClient(
	config: EventBridgeClientConfig = {},
	timeouts: { connectionTimeoutMs: number; requestTimeoutMs: number } = {
		connectionTimeoutMs: 3_000,
		requestTimeoutMs: 10_000,
	},
): EventBridgeClient {
	return new EventBridgeClient({
		// Without `throwOnRequestTimeout` the SDK only logs a warning when the request timeout passes.
		requestHandler: {
			connectionTimeout: timeouts.connectionTimeoutMs,
			requestTimeout: timeouts.requestTimeoutMs,
			throwOnRequestTimeout: true,
		},
		...config,
	});
}

export interface RelayOptions {
	client: Pick<EventBridgeClient, 'send'>;
	eventBusName: string;
	/** Aborts the PutEvents call in flight; the batch then counts as unavailable and charges nothing. */
	signal?: AbortSignal;
}

export interface RelayResult {
	published: number;
	/** Entries EventBridge rejected with an error that retrying will not fix: their `attempts` went up. */
	failed: number;
	/** The batch could not be settled because EventBridge was unreachable, throttled or answered oddly: no row was charged. */
	unavailable: boolean;
	/** Rows that reached `MAX_ATTEMPTS` in this batch. */
	parked: number;
}

type OutboxRow = typeof outbox.$inferSelect;

const StoredTraceparent = z.object({ traceparent: Traceparent });
const StoredTracestate = z.object({ tracestate: z.string() });

/**
 * The trace context stored with a row: its `traceparent` when valid, and its `tracestate` when that is a string. The two
 * are read separately, so a bad `tracestate` costs only itself and the trace of the click still continues. A row whose
 * column is empty or holds no valid `traceparent` yields no context at all.
 */
function storedTraceOf(row: OutboxRow): { traceparent: string; tracestate?: string } | undefined {
	const traceparent = StoredTraceparent.safeParse(row.traceContext);
	if (!traceparent.success) return undefined;
	const tracestate = StoredTracestate.safeParse(row.traceContext);
	return {
		traceparent: traceparent.data.traceparent,
		...(tracestate.success ? { tracestate: tracestate.data.tracestate } : {}),
	};
}

/**
 * The producer span of a row: a child of the request that wrote the row (its stored trace context), so the trace of a
 * click continues across the outbox. Every row gets its own span, because the rows of one batch come from different
 * traces. Without an SDK the span is not recorded, but it still carries the stored context on.
 */
function startPublishSpan(row: OutboxRow, eventBusName: string): Span {
	const stored = storedTraceOf(row) ?? {};
	return trace.getTracer('teleward-api').startSpan(
		'outbox.publish',
		{
			kind: SpanKind.PRODUCER,
			attributes: {
				'messaging.system': 'aws_eventbridge',
				'messaging.operation.type': 'send',
				'messaging.destination.name': eventBusName,
				'messaging.message.id': row.id,
				'teleward.event.type': row.eventType,
			},
		},
		propagation.extract(ROOT_CONTEXT, stored),
	);
}

/**
 * The EventBridge entry of a row: the CloudEvent is the `Detail`, with `traceparent` carried as an extension
 * attribute. The `traceparent` names the row's publish span, so the consumer's span is its child. The Detail always
 * holds the CloudEvent `time` (when the event happened), so a consumer never depends on the entry `Time`, which is sent
 * only while EventBridge still accepts it.
 */
function toEntry(row: OutboxRow, eventBusName: string, now: number, publishSpan: Span): PutEventsRequestEntry {
	const carrier: Record<string, string> = {};
	propagation.inject(trace.setSpan(context.active(), publishSpan), carrier);
	// Without a registered propagator (no SDK) the inject is a no-op: the stored context then travels on unchanged.
	const traceparent = carrier['traceparent'] ?? storedTraceOf(row)?.traceparent;
	return {
		EventBusName: eventBusName,
		Source: EVENT_SOURCE,
		DetailType: row.eventType,
		// The column is the single source of truth for the version: a row written before the column existed has no
		// `aggregateversion` in its payload, and the notifier rejects a CloudEvent without it.
		Detail: JSON.stringify({
			...(row.payload as object),
			aggregateversion: row.aggregateVersion,
			...(traceparent ? { traceparent } : {}),
		}),
		...(now - row.createdAt.getTime() < MAX_EVENT_TIME_AGE_MS ? { Time: row.createdAt } : {}),
	};
}

function parkedCounter() {
	return metrics.getMeter('teleward-api').createCounter('teleward.outbox.parked', {
		description: 'Outbox rows parked after EventBridge rejected them MAX_ATTEMPTS times.',
	});
}

/**
 * Publishes one batch of unpublished outbox rows: the oldest unpublished row of each aggregate, so the events of
 * an aggregate leave in version order and a row that fails holds back only its own aggregate. The rows stay locked
 * (`FOR UPDATE SKIP LOCKED`) until the batch is settled, so two relays never publish the same row. An entry
 * EventBridge accepted is marked published; one it permanently rejected keeps its row with `attempts` raised; an
 * outage or throttling charges nothing. A crash between PutEvents and the commit publishes the row again, so
 * delivery is at least once and consumers deduplicate on the CloudEvent id.
 */
export async function relayOnce(db: Database, options: RelayOptions): Promise<RelayResult> {
	return db.transaction(async (tx) => {
		const earlier = alias(outbox, 'earlier');
		const rows = await tx
			.select()
			.from(outbox)
			.where(
				and(
					isNull(outbox.publishedAt),
					lt(outbox.attempts, MAX_ATTEMPTS),
					// Only the head of an aggregate: nothing older of the same aggregate is still unpublished.
					notExists(
						tx
							.select({ one: sql`1` })
							.from(earlier)
							.where(
								and(
									eq(earlier.aggregateType, outbox.aggregateType),
									eq(earlier.aggregateId, outbox.aggregateId),
									lt(earlier.aggregateVersion, outbox.aggregateVersion),
									isNull(earlier.publishedAt),
								),
							),
					),
				),
			)
			.orderBy(asc(outbox.createdAt), asc(outbox.id))
			.limit(MAX_BATCH)
			.for('update', { skipLocked: true });
		if (rows.length === 0) return { published: 0, failed: 0, unavailable: false, parked: 0 };

		const accepted = new Set<string>();
		const rejected = new Set<string>();
		let unavailable = false;
		let failure: unknown;
		const now = Date.now();
		const publishSpans = rows.map((row) => startPublishSpan(row, options.eventBusName));
		try {
			const response = await options.client.send(
				new PutEventsCommand({
					Entries: rows.map((row, index) => toEntry(row, options.eventBusName, now, publishSpans[index]!)),
				}),
				options.signal ? { abortSignal: options.signal } : undefined,
			);
			const results = response.Entries ?? [];
			// A response that does not line up with the request cannot be trusted: nothing in it settles a row.
			if (results.length !== rows.length) {
				unavailable = true;
			} else {
				rows.forEach((row, index) => {
					const result = results[index]!;
					if (result.EventId && !result.ErrorCode) accepted.add(row.id);
					// An entry with an ErrorCode is a verdict on the row; one with neither field is an odd reply, not a verdict.
					else if (!result.ErrorCode || TRANSIENT_ENTRY_ERRORS.has(result.ErrorCode)) unavailable = true;
					else rejected.add(row.id);
				});
				// FailedEntryCount is the authority: a response that reports failures never marks the whole batch published.
				if ((response.FailedEntryCount ?? 0) > 0 && accepted.size === rows.length) {
					accepted.clear();
					unavailable = true;
				}
			}
		} catch (error) {
			unavailable = true;
			failure = error;
			console.error('The outbox relay could not reach EventBridge; the batch stays unpublished.', error);
		}
		// A span ends when its row is settled; a row that stays unpublished is an error on its trace.
		rows.forEach((row, index) => {
			const span = publishSpans[index]!;
			if (!accepted.has(row.id)) {
				span.recordException(failure instanceof Error ? failure : new Error('The row was not published.'));
				span.setStatus({ code: SpanStatusCode.ERROR, message: 'not published' });
			}
			span.end();
		});

		if (accepted.size > 0) {
			await tx
				.update(outbox)
				.set({ publishedAt: new Date() })
				.where(inArray(outbox.id, [...accepted]));
		}
		let parked = 0;
		if (rejected.size > 0) {
			const charged = await tx
				.update(outbox)
				.set({ attempts: sql`${outbox.attempts} + 1` })
				.where(inArray(outbox.id, [...rejected]))
				.returning({ id: outbox.id, eventType: outbox.eventType, attempts: outbox.attempts });
			for (const row of charged.filter((candidate) => candidate.attempts >= MAX_ATTEMPTS)) {
				parked += 1;
				console.error(
					'An outbox row is parked: EventBridge rejected it too often. Its aggregate waits until a person clears it.',
					{ outboxId: row.id, eventType: row.eventType, attempts: row.attempts },
				);
			}
			if (parked > 0) parkedCounter().add(parked);
		}
		return { published: accepted.size, failed: rejected.size, unavailable, parked };
	});
}

export interface RelayRunner {
	/** Stops polling and resolves once the batch in flight has settled, or after `stopTimeoutMs` at most. */
	stop(): Promise<void>;
}

export interface RelayBackoff {
	/** Delay after the first failed batch. */
	baseMs: number;
	/** The longest delay, however long the outage. */
	capMs: number;
}

/**
 * Exponential backoff with equal jitter: the ceiling doubles per consecutive failure up to `capMs`, and the delay is
 * drawn from the upper half of it, so many api tasks that fail together do not retry together.
 */
export function backoffDelay(
	failures: number,
	{ baseMs, capMs }: RelayBackoff,
	random: () => number = Math.random,
): number {
	const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, failures - 1));
	return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

/**
 * Polls the outbox until `stop()`: back to back while batches are full, else every `pollMs`. While EventBridge is
 * unavailable the wait grows with `backoff` (and nothing is charged to any row), and it resets with the first batch
 * that gets through.
 */
export function startOutboxRelay(
	db: Database,
	options: RelayOptions & { pollMs: number; backoff?: RelayBackoff; stopTimeoutMs?: number },
): RelayRunner {
	const controller = new AbortController();
	const { signal } = controller;
	// Aborts the PutEvents in flight when a graceful stop runs out of time.
	const sendController = new AbortController();
	const stopTimeoutMs = options.stopTimeoutMs ?? 5_000;
	const backoff = options.backoff ?? { baseMs: options.pollMs, capMs: 60_000 };
	const loop = (async () => {
		let failures = 0;
		while (!signal.aborted) {
			let result: RelayResult = { published: 0, failed: 0, unavailable: false, parked: 0 };
			let broken = false;
			try {
				result = await relayOnce(db, { ...options, signal: sendController.signal });
			} catch (error) {
				broken = true;
				console.error('The outbox relay failed; retrying.', error);
			}
			failures = broken || result.unavailable ? failures + 1 : 0;
			if (failures > 0) {
				await sleep(backoffDelay(failures, backoff), undefined, { signal }).catch(() => undefined);
			} else if (result.published < MAX_BATCH) {
				// A full batch of published rows means more are waiting. Anything else waits a poll.
				await sleep(options.pollMs, undefined, { signal }).catch(() => undefined);
			}
		}
	})();
	return {
		async stop() {
			controller.abort();
			// Let the batch in flight finish; if it hangs (a blackholed connection), abort the send so the
			// transaction ends without charging any row, then wait once more and give up.
			const settled = await Promise.race([loop.then(() => true), sleep(stopTimeoutMs).then(() => false)]);
			if (settled) return;
			sendController.abort();
			await Promise.race([loop, sleep(stopTimeoutMs)]);
		},
	};
}
