import { and, asc, eq, gt, gte, sql } from 'drizzle-orm';
import type { Database } from '../../infrastructure/persistence/database.js';
import type { PgNotifier } from '../../infrastructure/persistence/pg-notifier.js';
import { schedulingWaitingRoomCounters, schedulingWaitingRoomEvents } from '../../infrastructure/persistence/schema.js';
import type { EventLog } from '../../interface/sse/stream-hub.js';

/** PostgreSQL LISTEN/NOTIFY channel for WaitingRoom events; payload is the Station id. */
export const WAITING_ROOM_EVENTS_CHANNEL = 'teleward_waiting_room_events';

/** A database or an open transaction: what the writers below need. */
export type Executor = Pick<Database, 'execute' | 'insert' | 'select'>;

/**
 * Takes the next sequence number of a Station's WaitingRoom log. The counter row is incremented in the caller's
 * transaction, so its row lock makes writers of one Station queue up and sequence numbers follow commit order: a
 * reader that has seen number N can never see N-1 commit later. The lock is held until the transaction ends.
 */
export async function nextWaitingRoomSeq(tx: Executor, stationId: string): Promise<number> {
	const [counter] = await tx
		.insert(schedulingWaitingRoomCounters)
		.values({ stationId, lastSeq: 1 })
		.onConflictDoUpdate({
			target: schedulingWaitingRoomCounters.stationId,
			set: { lastSeq: sql`${schedulingWaitingRoomCounters.lastSeq} + 1` },
		})
		.returning({ seq: schedulingWaitingRoomCounters.lastSeq });
	return counter!.seq;
}

export async function insertWaitingRoomEvent(
	tx: Executor,
	stationId: string,
	seq: number,
	eventType: string,
	payload: unknown,
): Promise<void> {
	await tx.insert(schedulingWaitingRoomEvents).values({ stationId, seq, eventType, payload });
	await tx.execute(sql`SELECT pg_notify(${WAITING_ROOM_EVENTS_CHANNEL}, ${stationId})`);
}

/** The newest sequence number of a Station's WaitingRoom log, `0` before its first event. */
export async function latestWaitingRoomSeq(db: Executor, stationId: string): Promise<number> {
	const [row] = await db
		.select({ seq: schedulingWaitingRoomCounters.lastSeq })
		.from(schedulingWaitingRoomCounters)
		.where(eq(schedulingWaitingRoomCounters.stationId, stationId));
	return row?.seq ?? 0;
}

/** The WaitingRoom log as the shared SSE hub reads it. The scope is the Station id. */
export const waitingRoomLog = (db: Database, notifier?: PgNotifier): EventLog => ({
	latestSeq: (scope) => latestWaitingRoomSeq(db, scope),
	...(notifier
		? { subscribe: (scope, onNotify) => notifier.subscribe(WAITING_ROOM_EVENTS_CHANNEL, scope, onNotify) }
		: {}),
	async eventsAfter(scope, after, { limit, since }) {
		const rows = await db
			.select({
				seq: schedulingWaitingRoomEvents.seq,
				eventType: schedulingWaitingRoomEvents.eventType,
				payload: schedulingWaitingRoomEvents.payload,
			})
			.from(schedulingWaitingRoomEvents)
			.where(
				and(
					eq(schedulingWaitingRoomEvents.stationId, scope),
					gt(schedulingWaitingRoomEvents.seq, after),
					since ? gte(schedulingWaitingRoomEvents.createdAt, since) : undefined,
				),
			)
			.orderBy(asc(schedulingWaitingRoomEvents.seq))
			.limit(limit);
		return rows;
	},
});
