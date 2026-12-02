import type { AlertCloudEvent } from '@teleward/monitoring-protocol';

/**
 * The notification text of an Alert event. It names the vital and the Station, never the Patient, so the row and the
 * log line carry no personal data. The reader looks the Alert up by id.
 */
export function summaryOf(event: AlertCloudEvent): string {
	const { data } = event;
	if (event.type === 'monitoring.alert.raised') {
		const reading = `${event.data.code} ${event.data.value}${event.data.unit ? ` ${event.data.unit}` : ''}`;
		return `${event.data.severity.toUpperCase()} Alert at ${data.stationId}: ${reading}`;
	}
	return `Alert at ${event.data.stationId} acknowledged`;
}
