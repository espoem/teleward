import * as z from 'zod/mini';
import document from './patients-page.graphql?raw';

// The api accepts persisted operations only: the page sends the sha256 of this document, never the text.
// scripts/persisted-operations.ts writes the same hash into the api's manifest (`pnpm graphql:persist`).

const PatientsResponse = z.object({
	data: z.object({
		patients: z.object({
			totalCount: z.number(),
			edges: z.array(
				z.object({ cursor: z.string(), node: z.object({ id: z.string(), name: z.string(), birthDate: z.string() }) }),
			),
			pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.nullable(z.string()) }),
		}),
	}),
});

export interface PatientRow {
	id: string;
	name: string;
	birthDate: string;
}

export interface PatientsPage {
	rows: PatientRow[];
	total: number;
	/** The cursor of the next page, or `undefined` on the last one. */
	next: string | undefined;
}

export const PAGE_SIZE = 20;

async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Fetches one page of the Patients connection with the user's access token. Throws on any failure. */
export async function fetchPatients(accessToken: string, after?: string): Promise<PatientsPage> {
	const response = await fetch('/graphql', {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
		body: JSON.stringify({
			extensions: { persistedQuery: { version: 1, sha256Hash: await sha256Hex(document) } },
			variables: { first: PAGE_SIZE, after: after ?? null },
		}),
	});
	if (!response.ok) throw new Error(`The api answered ${response.status}.`);
	// A GraphQL error answers 200 without `data`, which this parse rejects.
	const { patients } = z.parse(PatientsResponse, await response.json()).data;
	return {
		rows: patients.edges.map((edge) => edge.node),
		total: patients.totalCount,
		next: patients.pageInfo.hasNextPage ? (patients.pageInfo.endCursor ?? undefined) : undefined,
	};
}
