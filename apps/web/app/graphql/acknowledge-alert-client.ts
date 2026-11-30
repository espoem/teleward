import * as z from 'zod/mini';
import document from './acknowledge-alert.graphql?raw';

const AcknowledgeResponse = z.object({
	data: z.object({
		acknowledgeAlert: z.nullable(
			z.object({
				id: z.string(),
				stationId: z.string(),
				severity: z.string(),
				acknowledgedBy: z.nullable(z.string()),
				acknowledgedAt: z.nullable(z.string()),
			}),
		),
	}),
});

async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function acknowledgeAlert(accessToken: string, id: string, acknowledgedBy?: string) {
	const response = await fetch('/graphql', {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
		body: JSON.stringify({
			extensions: { persistedQuery: { version: 1, sha256Hash: await sha256Hex(document) } },
			variables: { id, acknowledgedBy: acknowledgedBy ?? null },
		}),
	});
	if (!response.ok) throw new Error(`The api answered ${response.status}.`);
	const parsed = z.parse(AcknowledgeResponse, await response.json());
	return parsed.data.acknowledgeAlert;
}
