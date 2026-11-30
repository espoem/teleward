import * as z from 'zod/mini';
import document from './patients-page.graphql?raw';
import { persistedRequest } from './persisted';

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

/** Fetches one page of the Patients connection with the user's access token. Throws on any failure. */
export async function fetchPatients(accessToken: string, after?: string): Promise<PatientsPage> {
	const body = await persistedRequest('', accessToken, document, { first: PAGE_SIZE, after: after ?? null });
	// A GraphQL error answers 200 without `data`, which this parse rejects.
	const { patients } = z.parse(PatientsResponse, body).data;
	return {
		rows: patients.edges.map((edge) => edge.node),
		total: patients.totalCount,
		next: patients.pageInfo.hasNextPage ? (patients.pageInfo.endCursor ?? undefined) : undefined,
	};
}
