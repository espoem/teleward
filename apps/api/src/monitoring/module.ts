import type { Database } from '../infrastructure/persistence/database.js';
import type { PgNotifier } from '../infrastructure/persistence/pg-notifier.js';
import type { EventLog } from '../interface/sse/stream-hub.js';
import type { MonitoringConfig, MonitoringStore } from './application/ports.js';
import { createMonitoringStore } from './infrastructure/monitoring-store.js';
import { wardEventLog } from './infrastructure/ward-log.js';

/** What the interface layers need of Monitoring: its store, its settings and the Ward log the SSE stream replays. */
export interface MonitoringModule {
	store: MonitoringStore;
	config: MonitoringConfig;
	wardLog: EventLog;
}

export function createMonitoringModule(
	db: Database,
	config: MonitoringConfig,
	notifier?: PgNotifier,
): MonitoringModule {
	return { store: createMonitoringStore(db), config, wardLog: wardEventLog(db, notifier) };
}
