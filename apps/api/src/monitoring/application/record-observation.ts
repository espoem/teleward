import {
	alertRaised,
	isAlertSeverity,
	judge,
	observationRecorded,
	type NewObservation,
	type Observation,
	type Severity,
} from '@teleward/domain';
import type { ObservationPayload } from '@teleward/monitoring-protocol';
import type { MonitoringConfig, MonitoringStore } from './ports.js';

/**
 * Stores an Observation and, in the same transaction, its Ward event, the Alert a breached Threshold raises, and that
 * Alert's Ward event and outbox row. Either everything commits or nothing does, so a stream client never sees an
 * Observation the database lost, and no Alert exists without its notification event.
 *
 * Clinical raises `clinical.observation.recorded` for the stored record; Monitoring reacts to it here, in process.
 */
export function recordObservation(
	store: MonitoringStore,
	config: MonitoringConfig,
	values: NewObservation,
): Promise<Observation> {
	return store.transaction(async (tx) => {
		const observation = await tx.insertObservation(values);
		const recorded = observationRecorded(observation).data;
		const evaluation = judge(config.thresholds, recorded);
		if (evaluation?.outcome === 'unknown-unit') {
			console.warn('An Observation has a unit no Threshold can convert; it gets no severity.', {
				code: recorded.code,
				unit: evaluation.unit,
			});
		}
		const severity: Severity | undefined = evaluation?.outcome === 'classified' ? evaluation.severity : undefined;
		const payload: ObservationPayload = {
			stationId: config.stationId,
			observationId: recorded.observationId,
			patientId: recorded.patientId,
			code: recorded.code,
			value: recorded.value,
			unit: recorded.unit,
			effectiveAt: recorded.effectiveAt,
			...(severity ? { severity } : {}),
		};
		await tx.appendWardEvent(config.stationId, 'observation', payload);
		if (severity && isAlertSeverity(severity)) {
			const alert = await tx.insertAlert({ stationId: config.stationId, severity, observation });
			const raised = alertRaised(alert);
			await tx.appendWardEvent(config.stationId, 'alert.raised', raised.data);
			await tx.raise(raised, alert.id);
		}
		return observation;
	});
}
