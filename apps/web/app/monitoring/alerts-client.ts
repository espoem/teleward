import * as z from 'zod/mini';
import { AlertAcknowledgedPayload, AlertRaisedPayload, StationId } from '@teleward/monitoring-protocol';
import acknowledgeDocument from '~/graphql/acknowledge-alert.graphql?raw';
import alertsDocument from '~/graphql/alerts.graphql?raw';
import { persistedRequest } from '~/graphql/persisted';

/** `z.uuid()` accepts the nil UUID; no Alert has it. */
const AlertId = z.uuid().check(z.refine((id) => id !== '00000000-0000-0000-0000-000000000000'));

const AlertRow = z.strictObject({
	id: AlertId,
	stationId: StationId,
	observationId: AlertId,
	severity: z.enum(['warning', 'critical']),
	// The bounds of the protocol: what the api cannot send, the page does not render.
	code: AlertRaisedPayload.shape.code,
	value: AlertRaisedPayload.shape.value,
	unit: AlertRaisedPayload.shape.unit,
	acknowledgedBy: z.nullable(AlertAcknowledgedPayload.shape.acknowledgedBy),
	acknowledgedAt: z.nullable(z.iso.datetime()),
	createdAt: z.iso.datetime(),
});
export type AlertRow = z.infer<typeof AlertRow>;

const AlertsResponse = z.object({ data: z.object({ alerts: z.array(AlertRow) }) });
const AcknowledgeResponse = z.object({
	data: z.object({
		acknowledgeAlert: z.object({
			id: AlertId,
			acknowledgedBy: AlertAcknowledgedPayload.shape.acknowledgedBy,
			acknowledgedAt: z.iso.datetime(),
		}),
	}),
});
export type Acknowledgement = z.infer<typeof AcknowledgeResponse>['data']['acknowledgeAlert'];

/** The newest Alerts of a Station. Throws on any failure, including a GraphQL error. */
export async function fetchAlerts(
	baseUrl: string,
	accessToken: string,
	stationId: string,
	timeoutMs?: number,
): Promise<AlertRow[]> {
	const body = await persistedRequest(baseUrl, accessToken, alertsDocument, { stationId, first: 100 }, timeoutMs);
	return z.parse(AlertsResponse, body).data.alerts;
}

/** Acknowledges an Alert as the signed-in user; the api reads who from the token, so no name is sent. */
export async function acknowledgeAlert(
	baseUrl: string,
	accessToken: string,
	id: string,
	timeoutMs?: number,
): Promise<Acknowledgement> {
	const body = await persistedRequest(baseUrl, accessToken, acknowledgeDocument, { id }, timeoutMs);
	return z.parse(AcknowledgeResponse, body).data.acknowledgeAlert;
}
