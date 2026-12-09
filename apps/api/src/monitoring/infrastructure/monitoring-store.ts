import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Alert } from '@teleward/domain';
import type { Database } from '../../infrastructure/persistence/database.js';
import { appendToOutbox } from '../../infrastructure/persistence/outbox.js';
import { clinicalObservations, monitoringAlerts } from '../../infrastructure/persistence/schema.js';
import { observationToDomain } from '../../clinical/infrastructure/record-mappers.js';
import type { MonitoringStore, MonitoringTx } from '../application/ports.js';
import { appendWardEvent } from './ward-log.js';

type AlertRow = typeof monitoringAlerts.$inferSelect;

/** The CHECK constraint on `severity` keeps the column inside the Alert severities. */
export const alertToDomain = (row: AlertRow): Alert =>
	Object.freeze({ ...row, severity: row.severity as Alert['severity'] });

export function createMonitoringStore(db: Database): MonitoringStore {
	return {
		transaction: (work) =>
			db.transaction((tx) => {
				const monitoringTx: MonitoringTx = {
					async insertObservation(values) {
						const [row] = await tx.insert(clinicalObservations).values(values).returning();
						return observationToDomain(row!);
					},
					async insertAlert({ stationId, severity, observation }) {
						const [row] = await tx
							.insert(monitoringAlerts)
							.values({
								stationId,
								severity,
								observationId: observation.id,
								code: observation.code,
								value: observation.value,
								unit: observation.unit,
							})
							.returning();
						return alertToDomain(row!);
					},
					async lockAlert(alertId, stations) {
						const [row] = await tx
							.select()
							.from(monitoringAlerts)
							.where(and(eq(monitoringAlerts.id, alertId), inArray(monitoringAlerts.stationId, [...stations])))
							.for('update');
						return row ? alertToDomain(row) : undefined;
					},
					async saveAcknowledgement(alert) {
						await tx
							.update(monitoringAlerts)
							.set({ acknowledgedBy: alert.acknowledgedBy, acknowledgedAt: alert.acknowledgedAt })
							.where(eq(monitoringAlerts.id, alert.id));
					},
					appendWardEvent: (stationId, type, payload) => appendWardEvent(tx, stationId, type, payload),
					raise: (event, aggregateId) => appendToOutbox(tx, event, { aggregateType: 'monitoring', aggregateId }),
				};
				return work(monitoringTx);
			}),
		async listAlerts(stationId, limit) {
			const rows = await db
				.select()
				.from(monitoringAlerts)
				.where(eq(monitoringAlerts.stationId, stationId))
				.orderBy(desc(monitoringAlerts.id))
				.limit(limit);
			return rows.map(alertToDomain);
		},
	};
}
