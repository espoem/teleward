// Monitoring: the Alert. It records that a reading crossed a Threshold, and once a clinician acknowledges it, who and
// when. The first acknowledger stays: acknowledging again changes nothing.
import { createDomainEvent, type DomainEvent } from '../shared/domain-event.js';
import type { AlertSeverity } from './severity.js';

interface AlertBase {
	readonly id: string;
	readonly stationId: string;
	readonly severity: AlertSeverity;
	readonly observationId: string;
	readonly code: string;
	readonly value: string;
	readonly unit: string | null;
	readonly createdAt: Date;
}

/** An Alert not yet acknowledged by any clinician. */
export interface UnacknowledgedAlert extends AlertBase {
	readonly acknowledgedBy: null;
	readonly acknowledgedAt: null;
}

/** An Alert someone has acknowledged; both acknowledger and timestamp are always present together. */
export interface AcknowledgedAlert extends AlertBase {
	readonly acknowledgedBy: string;
	readonly acknowledgedAt: Date;
}

export type Alert = UnacknowledgedAlert | AcknowledgedAlert;

/**
 * `changed: false` when someone had already acknowledged: the first acknowledger stays and nothing is written.
 */
export type AcknowledgeOutcome =
	| { readonly alert: AcknowledgedAlert; readonly changed: true }
	| { readonly alert: AcknowledgedAlert; readonly changed: false };

/** The Alert after `subject` acknowledged it at `at`; an Alert that is already acknowledged comes back as it was. */
export function acknowledge(alert: Alert, subject: string, at: Date): AcknowledgeOutcome {
	if (alert.acknowledgedAt !== null) return { alert, changed: false };
	return { alert: Object.freeze({ ...alert, acknowledgedBy: subject, acknowledgedAt: new Date(at) }), changed: true };
}

/** What the `monitoring.alert.raised` event carries; the wire contract in `@teleward/monitoring-protocol` parses it. */
export type AlertRaisedData = {
	alertId: string;
	stationId: string;
	observationId: string;
	severity: AlertSeverity;
	code: string;
	value: string;
	unit: string | null;
	createdAt: string;
};
export type AlertAcknowledgedData = {
	alertId: string;
	stationId: string;
	acknowledgedBy: string;
	acknowledgedAt: string;
};

export type AlertRaised = DomainEvent<'monitoring.alert.raised', AlertRaisedData>;
export type AlertAcknowledged = DomainEvent<'monitoring.alert.acknowledged', AlertAcknowledgedData>;

const alertRaisedData = (alert: Alert): AlertRaisedData => ({
	alertId: alert.id,
	stationId: alert.stationId,
	observationId: alert.observationId,
	severity: alert.severity,
	code: alert.code,
	value: alert.value,
	unit: alert.unit,
	createdAt: alert.createdAt.toISOString(),
});

const alertAcknowledgedData = (alert: AcknowledgedAlert): AlertAcknowledgedData => ({
	alertId: alert.id,
	stationId: alert.stationId,
	acknowledgedBy: alert.acknowledgedBy,
	acknowledgedAt: alert.acknowledgedAt.toISOString(),
});

export const alertRaised = (alert: Alert, clock?: () => Date): AlertRaised =>
	createDomainEvent('monitoring.alert.raised', alertRaisedData(alert), clock);

export const alertAcknowledged = (alert: AcknowledgedAlert, clock?: () => Date): AlertAcknowledged =>
	createDomainEvent('monitoring.alert.acknowledged', alertAcknowledgedData(alert), clock);
