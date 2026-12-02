import { and, asc, eq, gt, gte, sql } from 'drizzle-orm';
import type { WardEventType } from '@teleward/monitoring-protocol';
import type { Database } from '../infrastructure/persistence/database.js';
import { monitoringWardCounters, monitoringWardEvents } from '../infrastructure/persistence/schema.js';

/** A database or an open transaction: what the writers below need. */
export type Executor = Pick<Database, 'insert' | 'select' | 'update'>;

export interface StoredWardEvent {
	seq: number;
	eventType: WardEventType;
	payload: unknown;
}

/**
 * Appends one Ward event to a Station's log and returns its sequence number. The counter row is incremented in the
 * caller's transaction, so the row lock makes writers of one Station queue up: sequence numbers follow commit
 * order and a reader that has seen number N can never see N-1 commit later.
 */
export async function appendWardEvent(
	tx: Executor,
	stationId: string,
	eventType: WardEventType,
	payload: unknown,
): Promise<number> {
	const [counter] = await tx
		.insert(monitoringWardCounters)
		.values({ stationId, lastSeq: 1 })
		.onConflictDoUpdate({
			target: monitoringWardCounters.stationId,
			set: { lastSeq: sql`${monitoringWardCounters.lastSeq} + 1` },
		})
		.returning({ seq: monitoringWardCounters.lastSeq });
	const seq = counter!.seq;
	await tx.insert(monitoringWardEvents).values({ stationId, seq, eventType, payload });
	return seq;
}

/** The newest sequence number of a Station, `0` before its first event. */
export async function latestSeq(db: Executor, stationId: string): Promise<number> {
	const [row] = await db
		.select({ seq: monitoringWardCounters.lastSeq })
		.from(monitoringWardCounters)
		.where(eq(monitoringWardCounters.stationId, stationId));
	return row?.seq ?? 0;
}

/** Events after `after` in sequence order. `since` drops events older than the replay window. */
export async function wardEventsAfter(
	db: Executor,
	stationId: string,
	after: number,
	{ limit, since }: { limit: number; since?: Date },
): Promise<StoredWardEvent[]> {
	const rows = await db
		.select({
			seq: monitoringWardEvents.seq,
			eventType: monitoringWardEvents.eventType,
			payload: monitoringWardEvents.payload,
		})
		.from(monitoringWardEvents)
		.where(
			and(
				eq(monitoringWardEvents.stationId, stationId),
				gt(monitoringWardEvents.seq, after),
				since ? gte(monitoringWardEvents.createdAt, since) : undefined,
			),
		)
		.orderBy(asc(monitoringWardEvents.seq))
		.limit(limit);
	// The CHECK constraint on `event_type` keeps the column inside WardEventType.
	return rows as StoredWardEvent[];
}
