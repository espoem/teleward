import type { Express } from 'express';
import { createYoga } from 'graphql-yoga';
import { createSchema } from 'graphql-yoga';
import { createDatabase } from '../../infrastructure/persistence/database.js';
import { clinicalEncounters, clinicalObservations, clinicalPatients } from '../../infrastructure/persistence/schema.js';
import type { Pool } from 'pg';

function encodeCursor(id: string): string {
	return Buffer.from(id, 'utf8').toString('base64url');
}
function decodeCursor(cursor: string | null | undefined): string | null {
	if (!cursor) return null;
	try {
		return Buffer.from(cursor, 'base64url').toString('utf8');
	} catch {
		return null;
	}
}

export function registerGraphqlRoutes(app: Express, pool: Pool): void {
	const db = () => createDatabase(pool);

	const schema = createSchema({
		typeDefs: /* GraphQL */ `
			type Patient {
				id: ID!
				name: String!
				birthDate: String!
			}
			type Encounter {
				id: ID!
				patientId: ID!
				status: String!
				classCode: String!
				reason: String
			}
			type Observation {
				id: ID!
				patientId: ID!
				encounterId: ID
				code: String!
				value: String!
				unit: String
			}
			type PatientEdge {
				node: Patient!
				cursor: String!
			}
			type PatientConnection {
				edges: [PatientEdge!]!
				pageInfo: PageInfo!
				totalCount: Int!
			}
			type EncounterEdge {
				node: Encounter!
				cursor: String!
			}
			type EncounterConnection {
				edges: [EncounterEdge!]!
				pageInfo: PageInfo!
				totalCount: Int!
			}
			type ObservationEdge {
				node: Observation!
				cursor: String!
			}
			type ObservationConnection {
				edges: [ObservationEdge!]!
				pageInfo: PageInfo!
				totalCount: Int!
			}
			type PageInfo {
				hasNextPage: Boolean!
				hasPreviousPage: Boolean!
				startCursor: String
				endCursor: String
			}
			type Query {
				patients(first: Int, after: String): PatientConnection!
				encounters(first: Int, after: String, patientId: ID): EncounterConnection!
				observations(first: Int, after: String, patientId: ID): ObservationConnection!
			}
		`,
		resolvers: {
			Query: {
				patients: async (_parent: unknown, args: { first?: number; after?: string }) => {
					const first = Math.min(Math.max(args.first ?? 20, 1), 100);
					const after = decodeCursor(args.after);
					const rows = (await db().select().from(clinicalPatients)).toSorted((a, b) => (a.id > b.id ? 1 : -1));
					const startIndex = after ? rows.findIndex((r) => r.id === after) + 1 : 0;
					const slice = rows.slice(startIndex, startIndex + first);
					const hasNextPage = startIndex + first < rows.length;
					return {
						edges: slice.map((r) => ({
							node: { id: r.id, name: r.name, birthDate: r.birthDate },
							cursor: encodeCursor(r.id),
						})),
						pageInfo: {
							hasNextPage,
							hasPreviousPage: startIndex > 0,
							startCursor: slice.length ? encodeCursor(slice[0]!.id) : null,
							endCursor: slice.length ? encodeCursor(slice[slice.length - 1]!.id) : null,
						},
						totalCount: rows.length,
					};
				},
				encounters: async (_parent: unknown, args: { first?: number; after?: string; patientId?: string }) => {
					const first = Math.min(Math.max(args.first ?? 20, 1), 100);
					const after = decodeCursor(args.after);
					let rows = await db().select().from(clinicalEncounters);
					if (args.patientId) rows = rows.filter((r) => r.patientId === args.patientId);
					rows = rows.toSorted((a, b) => (a.id > b.id ? 1 : -1));
					const startIndex = after ? rows.findIndex((r) => r.id === after) + 1 : 0;
					const slice = rows.slice(startIndex, startIndex + first);
					const hasNextPage = startIndex + first < rows.length;
					return {
						edges: slice.map((r) => ({
							node: { id: r.id, patientId: r.patientId, status: r.status, classCode: r.classCode, reason: r.reason },
							cursor: encodeCursor(r.id),
						})),
						pageInfo: {
							hasNextPage,
							hasPreviousPage: startIndex > 0,
							startCursor: slice.length ? encodeCursor(slice[0]!.id) : null,
							endCursor: slice.length ? encodeCursor(slice[slice.length - 1]!.id) : null,
						},
						totalCount: rows.length,
					};
				},
				observations: async (_parent: unknown, args: { first?: number; after?: string; patientId?: string }) => {
					const first = Math.min(Math.max(args.first ?? 20, 1), 100);
					const after = decodeCursor(args.after);
					let rows = await db().select().from(clinicalObservations);
					if (args.patientId) rows = rows.filter((r) => r.patientId === args.patientId);
					rows = rows.toSorted((a, b) => (a.id > b.id ? 1 : -1));
					const startIndex = after ? rows.findIndex((r) => r.id === after) + 1 : 0;
					const slice = rows.slice(startIndex, startIndex + first);
					const hasNextPage = startIndex + first < rows.length;
					return {
						edges: slice.map((r) => ({
							node: {
								id: r.id,
								patientId: r.patientId,
								encounterId: r.encounterId,
								code: r.code,
								value: r.value,
								unit: r.unit,
							},
							cursor: encodeCursor(r.id),
						})),
						pageInfo: {
							hasNextPage,
							hasPreviousPage: startIndex > 0,
							startCursor: slice.length ? encodeCursor(slice[0]!.id) : null,
							endCursor: slice.length ? encodeCursor(slice[slice.length - 1]!.id) : null,
						},
						totalCount: rows.length,
					};
				},
			},
		},
	});

	const yoga = createYoga({ schema, graphqlEndpoint: '/graphql' });
	app.use('/graphql', yoga as any);
}
