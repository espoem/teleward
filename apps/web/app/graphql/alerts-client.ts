import * as z from 'zod/mini';
import document from './alerts.graphql?raw';

const AlertsResponse = z.object({
	data: z.object({
		alerts: z.array(
			z.object({
				id: z.string(),
				stationId: z.string(),
				severity: z.string(),
				acknowledgedBy: z.nullable(z.string()),
				acknowledgedAt: z.nullable(z.string()),
				createdAt: z.string(),
			}),
		),
	}),
});

async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface AlertRow {
	id: string;
	stationId: string;
	severity: string;
	acknowledgedBy: string | null;
	acknowledgedAt: string | null;
	createdAt: string;
}

export async function fetchAlerts(accessToken: string, stationId?: string): Promise<AlertRow[]> {
	const response = await fetch('/graphql', {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
		body: JSON.stringify({
			extensions: { persistedQuery: { version: 1, sha256Hash: await sha256Hex(document) } },
			variables: { stationId: stationId ?? null },
		}),
	});
	if (!response.ok) throw new Error(`The api answered ${response.status}.`);
	return z.parse(AlertsResponse, await response.json()).data.alerts;
}
