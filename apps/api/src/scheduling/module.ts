import type pg from 'pg';
import { createDatabase } from '../infrastructure/persistence/database.js';
import type { PgNotifier } from '../infrastructure/persistence/pg-notifier.js';
import type { EventLog } from '../interface/sse/stream-hub.js';
import type { SchedulingReads, SchedulingStore } from './application/ports.js';
import { createSchedulingStore } from './infrastructure/appointment-store.js';
import { waitingRoomLog } from './infrastructure/waiting-room-log.js';

export interface SchedulingOptions {
	/** The Stations that take bookings. Defaults to `icu-1`, the one Station of the dashboard. */
	stationIds?: readonly string[];
	/** The clock. Tests inject one; production uses the system clock. */
	now?: () => Date;
	/** Optional PostgreSQL LISTEN/NOTIFY multiplexer for zero-poll SSE wakeups. */
	notifier?: PgNotifier;
}

/** What the interface layer needs of Scheduling: its store, its reads, its log and its rules of the day. */
export interface SchedulingModule {
	store: SchedulingStore;
	reads: SchedulingReads;
	waitingRoomLog: EventLog;
	stationIds: ReadonlySet<string>;
	now: () => Date;
}

const DEFAULT_SCHEDULING_STATIONS = ['icu-1'] as const;

export function createSchedulingModule(pool: pg.Pool, options: SchedulingOptions = {}): SchedulingModule {
	const db = createDatabase(pool);
	return {
		...createSchedulingStore(db),
		waitingRoomLog: waitingRoomLog(db, options.notifier),
		stationIds: new Set(options.stationIds ?? DEFAULT_SCHEDULING_STATIONS),
		now: options.now ?? (() => new Date()),
	};
}
