import * as z from 'zod/mini';
import { StationId } from '@teleward/monitoring-protocol';
import acknowledgeDocument from '~/graphql/acknowledge-alert.graphql?raw';
import alertsDocument from '~/graphql/alerts.graphql?raw';
import { persistedRequest } from '~/graphql/persisted';

const AlertRow = z.object({
	id: z.uuid(),
	stationId: StationId,
	observationId: z.uuid(),
	severity: z.enum(['warning', 'critical']),
	code: z.string(),
	value: z.string(),
	unit: z.nullable(z.string()),
	acknowledgedBy: z.nullable(z.string()),
	acknowledgedAt: z.nullable(z.iso.datetime()),
	createdAt: z.iso.datetime(),
});
export type AlertRow = z.infer<typeof AlertRow>;

const AlertsResponse = z.object({ data: z.object({ alerts: z.array(AlertRow) }) });
const AcknowledgeResponse = z.object({
	data: z.object({
		acknowledgeAlert: z.object({ id: z.uuid(), acknowledgedBy: z.string(), acknowledgedAt: z.iso.datetime() }),
	}),
});
export type Acknowledgement = z.infer<typeof AcknowledgeResponse>['data']['acknowledgeAlert'];

/** The newest Alerts of a Station. Throws on any failure, including a GraphQL error. */
export async function fetchAlerts(baseUrl: string, accessToken: string, stationId: string): Promise<AlertRow[]> {
	const body = await persistedRequest(baseUrl, accessToken, alertsDocument, { stationId, first: 100 });
	return z.parse(AlertsResponse, body).data.alerts;
}

/** Acknowledges an Alert as the signed-in user; the api reads who from the token, so no name is sent. */
export async function acknowledgeAlert(baseUrl: string, accessToken: string, id: string): Promise<Acknowledgement> {
	const body = await persistedRequest(baseUrl, accessToken, acknowledgeDocument, { id });
	return z.parse(AcknowledgeResponse, body).data.acknowledgeAlert;
}
