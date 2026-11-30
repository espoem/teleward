import type { ObservationPayload } from '@teleward/monitoring-protocol';
import type { ObservationRow } from '../infrastructure/persistence/clinical-store.js';
import type { Database } from '../infrastructure/persistence/database.js';
import { clinicalObservations } from '../infrastructure/persistence/schema.js';
import { raiseAlert } from './alerts.js';
import { classify, readingOf, type Thresholds } from './thresholds.js';
import { appendWardEvent } from './ward-events.js';

export interface MonitoringConfig {
	/** The Station every Observation belongs to until Beds map Patients to Stations. */
	stationId: string;
	thresholds: Thresholds;
}

/**
 * Stores an Observation and, in the same transaction, its Ward event, the Alert a breached Threshold raises, and
 * that Alert's Ward event and outbox row. Either everything commits or nothing does, so a stream client never sees
 * an Observation the database lost, and no Alert exists without its notification event.
 */
export function recordObservation(
	db: Database,
	config: MonitoringConfig,
	values: typeof clinicalObservations.$inferInsert,
): Promise<ObservationRow> {
	return db.transaction(async (tx) => {
		const [row] = await tx.insert(clinicalObservations).values(values).returning();
		const observation = row!;
		const reading = readingOf(observation.value);
		const severity = reading === undefined ? undefined : classify(config.thresholds, observation.code, reading);
		const payload: ObservationPayload = {
			stationId: config.stationId,
			observationId: observation.id,
			patientId: observation.patientId,
			code: observation.code,
			value: observation.value,
			unit: observation.unit,
			effectiveAt: observation.effectiveAt.toISOString(),
			...(severity ? { severity } : {}),
		};
		await appendWardEvent(tx, config.stationId, 'observation', payload);
		if (severity === 'warning' || severity === 'critical') {
			await raiseAlert(tx, { stationId: config.stationId, severity, observation });
		}
		return observation;
	});
}
