import { PutEventsCommand, type EventBridgeClient, type PutEventsRequestEntry } from '@aws-sdk/client-eventbridge';
import { and, asc, inArray, isNull, lt, sql } from 'drizzle-orm';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Database } from '../infrastructure/persistence/database.js';
import { outbox } from '../infrastructure/persistence/schema.js';

/** EventBridge accepts at most 10 entries in one PutEvents call. */
export const MAX_BATCH = 10;
/** A row that failed this often is left for a human: it no longer blocks the queue behind it. */
export const MAX_ATTEMPTS = 20;
/** The EventBridge `source` of every event this api publishes; rules match on it. */
export const EVENT_SOURCE = 'teleward.monitoring';

export interface RelayOptions {
	client: Pick<EventBridgeClient, 'send'>;
	eventBusName: string;
}

export interface RelayResult {
	published: number;
	failed: number;
}

type OutboxRow = typeof outbox.$inferSelect;

/** The EventBridge entry of a row: the CloudEvent is the `Detail`, with `traceparent` carried as an extension attribute. */
function toEntry(row: OutboxRow, eventBusName: string): PutEventsRequestEntry {
	const traceparent = (row.traceContext as { traceparent?: string } | null)?.traceparent;
	return {
		EventBusName: eventBusName,
		Source: EVENT_SOURCE,
		DetailType: row.eventType,
		Detail: JSON.stringify({ ...(row.payload as object), ...(traceparent ? { traceparent } : {}) }),
		Time: row.createdAt,
	};
}

/**
 * Publishes one batch of unpublished outbox rows, oldest first. The rows stay locked (`FOR UPDATE SKIP LOCKED`)
 * until the batch is settled, so two relays never publish the same row. An entry EventBridge accepted is marked
 * published; one it rejected keeps its row with `attempts` raised. A crash between PutEvents and the commit
 * publishes the row again, so delivery is at least once and consumers deduplicate on the CloudEvent id.
 */
export async function relayOnce(db: Database, options: RelayOptions): Promise<RelayResult> {
	return db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(outbox)
			.where(and(isNull(outbox.publishedAt), lt(outbox.attempts, MAX_ATTEMPTS)))
			.orderBy(asc(outbox.createdAt), asc(outbox.id))
			.limit(MAX_BATCH)
			.for('update', { skipLocked: true });
		if (rows.length === 0) return { published: 0, failed: 0 };

		const accepted = new Set<string>();
		try {
			const response = await options.client.send(
				new PutEventsCommand({ Entries: rows.map((row) => toEntry(row, options.eventBusName)) }),
			);
			const results = response.Entries ?? [];
			// A response that does not line up with the request is a failure: nothing in it can be trusted.
			if (results.length === rows.length) {
				rows.forEach((row, index) => {
					const result = results[index]!;
					if (result.EventId && !result.ErrorCode) accepted.add(row.id);
				});
			}
			// FailedEntryCount is the authority: a response that reports failures never marks the whole batch published.
			if ((response.FailedEntryCount ?? 0) > 0 && accepted.size === rows.length) accepted.clear();
		} catch (error) {
			console.error('The outbox relay could not reach EventBridge; the batch stays unpublished.', error);
		}

		const failedIds = rows.filter((row) => !accepted.has(row.id)).map((row) => row.id);
		if (accepted.size > 0) {
			await tx
				.update(outbox)
				.set({ publishedAt: new Date() })
				.where(inArray(outbox.id, [...accepted]));
		}
		if (failedIds.length > 0) {
			await tx
				.update(outbox)
				.set({ attempts: sql`${outbox.attempts} + 1` })
				.where(inArray(outbox.id, failedIds));
		}
		return { published: accepted.size, failed: failedIds.length };
	});
}

export interface RelayRunner {
	/** Stops polling and resolves once the batch in flight has settled. */
	stop(): Promise<void>;
}

/** Polls the outbox until `stop()`: back to back while batches are full, else every `pollMs`. */
export function startOutboxRelay(db: Database, options: RelayOptions & { pollMs: number }): RelayRunner {
	const controller = new AbortController();
	const { signal } = controller;
	const loop = (async () => {
		while (!signal.aborted) {
			let result: RelayResult = { published: 0, failed: 0 };
			try {
				result = await relayOnce(db, options);
			} catch (error) {
				console.error('The outbox relay failed; retrying.', error);
			}
			// A full batch of published rows means more are waiting. Anything else (idle, or failures) waits a poll.
			if (result.published < MAX_BATCH) {
				await sleep(options.pollMs, undefined, { signal }).catch(() => undefined);
			}
		}
	})();
	return {
		async stop() {
			controller.abort();
			await loop;
		},
	};
}
