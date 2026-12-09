import { acknowledge, alertAcknowledged, type AcknowledgeOutcome, type Alert } from '@teleward/domain';
import type { MonitoringStore } from './ports.js';

/** The most Alerts one list call returns. */
export const MAX_ALERTS = 100;

/**
 * Acknowledges an Alert for `subject`. The Alert is read under a row lock, so two clinicians who press the button
 * together cannot both win: one gets `changed: true`, the other sees who was first. Only Alerts of the caller's
 * `stations` are visible: an Alert of another Station is indistinguishable from one that does not exist, so its id
 * leaks nothing. Resolves `undefined` in both cases.
 */
export async function acknowledgeAlert(
	store: MonitoringStore,
	alertId: string,
	subject: string,
	stations: ReadonlySet<string>,
	now: () => Date = () => new Date(),
): Promise<AcknowledgeOutcome | undefined> {
	if (stations.size === 0) return undefined;
	return store.transaction(async (tx) => {
		const current = await tx.lockAlert(alertId, stations);
		if (!current) return undefined;
		const outcome = acknowledge(current, subject, now());
		if (!outcome.changed) return outcome;
		await tx.saveAcknowledgement(outcome.alert);
		const event = alertAcknowledged(outcome.alert);
		await tx.appendWardEvent(outcome.alert.stationId, 'alert.acknowledged', event.data);
		await tx.raise(event, outcome.alert.id);
		return outcome;
	});
}

/** The newest Alerts of a Station, newest first (ids are uuidv7, so id order is creation order). */
export function listAlerts(store: MonitoringStore, stationId: string, limit: number = MAX_ALERTS): Promise<Alert[]> {
	return store.listAlerts(stationId, Math.min(limit, MAX_ALERTS));
}
