import type { ObservationPayload, Severity } from '@teleward/monitoring-protocol';
import type { ObservationRow } from '../infrastructure/persistence/clinical-store.js';
import type { Database } from '../infrastructure/persistence/database.js';
import { clinicalObservations } from '../infrastructure/persistence/schema.js';
import { raiseAlert } from './alerts.js';
import { evaluate, type Thresholds } from './thresholds.js';
import { appendWardEvent } from './ward-events.js';

export interface MonitoringConfig {
	/** The Station every Observation belongs to until Beds map Patients to Stations. */
	stationId: string;
	thresholds: Thresholds;
}

/**
 * The severity of a stored Observation, or `undefined` when none can be given. A quantity is stored as the text of
 * its number, so `Number` restores exactly the value the client sent, whatever its magnitude. Free text (a
 * `valueString`) is no reading. An unknown unit is logged and left unclassified.
 */
function severityOf(thresholds: Thresholds, observation: ObservationRow): Severity | undefined {
	if (observation.unit === null) return undefined;
	const value = Number(observation.value);
	if (!Number.isFinite(value)) return undefined;
	const result = evaluate(thresholds, observation.code, value, observation.unit);
	if (result.outcome === 'unknown-unit') {
		console.warn('An Observation has a unit no Threshold can convert; it gets no severity.', {
			code: observation.code,
			unit: result.unit,
		});
	}
	return result.outcome === 'classified' ? result.severity : undefined;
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
		const severity = severityOf(config.thresholds, observation);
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
