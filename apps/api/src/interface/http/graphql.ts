import { GraphQLError, NoSchemaIntrospectionCustomRule } from 'graphql';
import { usePersistedOperations } from '@graphql-yoga/plugin-persisted-operations';
import { eq, type SQL } from 'drizzle-orm';
import type { Express, Request, RequestHandler, Response } from 'express';
import { createSchema, createYoga, type Plugin } from 'graphql-yoga';
import type pg from 'pg';
import * as z from 'zod/mini';
import type { AccessTokenVerifier } from '../../infrastructure/identity/access-token.js';
import {
	clinicalStores,
	type ClinicalStore,
	type Compartment,
} from '../../infrastructure/persistence/clinical-store.js';
import { createDatabase } from '../../infrastructure/persistence/database.js';
import { acknowledgeAlert, listAlerts } from '../../infrastructure/persistence/monitoring-store.js';
import { decodeCursor, DEFAULT_PAGE_SIZE, encodeCursor, PageSize } from '../../infrastructure/persistence/paging.js';
import { clinicalEncounters, clinicalObservations } from '../../infrastructure/persistence/schema.js';
import { accessTokenOf, compartmentOf, READ_SCOPES } from './compartment.js';
import { complexityLimit } from './graphql-limits.js';
import persistedOperations from './persisted-operations.json' with { type: 'json' };
import { requireScope } from './require-scope.js';

// Relay connections for the dashboard lists. Forward pagination only (`first`/`after`): the cursor is an opaque
// keyset position (see paging.ts), so `before`/`last` would need a second ordering.

const typeDefs = /* GraphQL */ `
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
	type Alert {
		id: ID!
		stationId: String!
		bedId: ID
		severity: String!
		message: String
		acknowledgedBy: String
		acknowledgedAt: String
		createdAt: String!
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
	type Alert {
		id: ID!
		stationId: String!
		bedId: ID
		severity: String!
		message: String
		acknowledgedBy: String
		acknowledgedAt: String
		createdAt: String!
	}
	type Query {
		patients(first: Int, after: String): PatientConnection!
		encounters(first: Int, after: String, patientId: ID): EncounterConnection!
		observations(first: Int, after: String, patientId: ID): ObservationConnection!
		alerts(stationId: String): [Alert!]!
	}
	type Mutation {
		acknowledgeAlert(id: ID!, acknowledgedBy: String): Alert
	}
`;

const Args = z.object({
	// A client sends `null` for an argument it leaves out.
	first: z.nullish(PageSize),
	after: z.nullish(z.string().check(z.minLength(1), z.maxLength(200))),
	patientId: z.nullish(z.uuid()),
});

function invalidArgument(argument: string): GraphQLError {
	return new GraphQLError(`Invalid ${argument}.`, { extensions: { code: 'BAD_USER_INPUT', argument } });
}

/** Validates a field's arguments; any failure is a GraphQL error naming the argument, never a 500. */
function parseArgs(args: unknown): { size: number; after?: string; patientId?: string } {
	const parsed = Args.safeParse(args);
	if (!parsed.success) throw invalidArgument(String(parsed.error.issues[0]?.path[0] ?? 'arguments'));
	const { first, after, patientId } = parsed.data;
	const cursor = after == null ? undefined : decodeCursor(after);
	if (after != null && cursor === undefined) throw invalidArgument('after');
	return {
		size: first ?? DEFAULT_PAGE_SIZE,
		...(cursor ? { after: cursor } : {}),
		...(patientId ? { patientId: patientId.toLowerCase() } : {}),
	};
}

/** The one connection builder for all three lists. */
async function connection<Row extends { id: string }>(
	store: ClinicalStore<Row>,
	filters: SQL | undefined,
	compartment: Compartment,
	request: { size: number; after?: string },
) {
	const page = await store.page(filters, compartment, request);
	return {
		edges: page.rows.map((node) => ({ node, cursor: encodeCursor(node.id) })),
		pageInfo: {
			hasNextPage: page.hasNextPage,
			hasPreviousPage: false,
			startCursor: page.rows[0] ? encodeCursor(page.rows[0].id) : null,
			endCursor: page.endCursor ?? null,
		},
		// A function: graphql runs it only when a client selects totalCount, so the count query is opt-in.
		totalCount: () => store.count(filters, compartment),
	};
}

interface Context {
	req: Request;
	res: Response;
}

function compartmentFrom(context: Context): Compartment {
	const compartment = compartmentOf(accessTokenOf(context.res));
	if (!compartment)
		throw new GraphQLError('The access token is not linked to a Patient.', { extensions: { code: 'FORBIDDEN' } });
	return compartment;
}

export interface GraphqlOptions {
	/** Development only: arbitrary operations, introspection and GraphiQL. Every other mode runs persisted operations only. */
	development?: boolean;
}

/** Operations a client may send by hash, from the manifest `pnpm graphql:persist` generates. */
const persisted = new Map<string, string>(Object.entries(persistedOperations));

export function registerGraphqlRoutes(
	app: Express,
	pool: pg.Pool,
	accessTokens: AccessTokenVerifier,
	preAuth: readonly RequestHandler[],
	{ development = false }: GraphqlOptions = {},
): void {
	const stores = clinicalStores(createDatabase(pool));
	const db = createDatabase(pool);

	const schema = createSchema<Context>({
		typeDefs,
		resolvers: {
			Query: {
				patients: (_parent: unknown, args: unknown, context: Context) => {
					const { size, after } = parseArgs(args);
					return connection(stores.patients, undefined, compartmentFrom(context), {
						size,
						...(after ? { after } : {}),
					});
				},
				encounters: (_parent: unknown, args: unknown, context: Context) => {
					const { size, after, patientId } = parseArgs(args);
					const filters = patientId ? eq(clinicalEncounters.patientId, patientId) : undefined;
					return connection(stores.encounters, filters, compartmentFrom(context), {
						size,
						...(after ? { after } : {}),
					});
				},
				observations: (_parent: unknown, args: unknown, context: Context) => {
					const { size, after, patientId } = parseArgs(args);
					const filters = patientId ? eq(clinicalObservations.patientId, patientId) : undefined;
					return connection(stores.observations, filters, compartmentFrom(context), {
						size,
						...(after ? { after } : {}),
					});
				},
				alerts: async (_parent: unknown, args: unknown) => {
					const stationId = (args as { stationId?: string | null })?.stationId ?? undefined;
					const rows = await listAlerts(db, stationId ?? undefined);
					return rows.map((r) => ({
						id: r.id,
						stationId: r.stationId,
						bedId: r.bedId,
						severity: r.severity,
						message: r.message,
						acknowledgedBy: r.acknowledgedBy,
						acknowledgedAt: r.acknowledgedAt ? r.acknowledgedAt.toISOString() : null,
						createdAt: r.createdAt.toISOString(),
					}));
				},
			},
			Mutation: {
				acknowledgeAlert: async (_parent: unknown, args: unknown, _context: Context) => {
					const { id, acknowledgedBy } = args as { id: string; acknowledgedBy?: string | null };
					const user = acknowledgedBy ?? 'clinician';
					let result: any;
					await db.transaction(async (tx: any) => {
						result = await acknowledgeAlert(tx, id, user);
					});
					if (!result) return null;
					return {
						id: result.id,
						stationId: result.stationId,
						bedId: result.bedId,
						severity: result.severity,
						message: result.message,
						acknowledgedBy: result.acknowledgedBy,
						acknowledgedAt: result.acknowledgedAt ? result.acknowledgedAt.toISOString() : null,
						createdAt: result.createdAt.toISOString(),
					};
				},
			},
		},
	});

	const hardening: Plugin<Context> = {
		onValidate({ addValidationRule }) {
			addValidationRule(complexityLimit({ maxDepth: 6, maxFields: 60 }));
			if (!development) addValidationRule(NoSchemaIntrospectionCustomRule);
		},
	};

	const yoga = createYoga<Context>({
		schema,
		graphqlEndpoint: '/graphql',
		graphiql: development,
		landingPage: false,
		plugins: [
			usePersistedOperations({
				getPersistedOperation: (hash) => persisted.get(hash) ?? null,
				allowArbitraryOperations: development,
			}),
			hardening,
		],
	});

	// Same gates as /fhir, in the same order: rate limit (in preAuth), then the verified access token, then the resolvers.
	app.use('/graphql', ...preAuth, requireScope(accessTokens, READ_SCOPES), yoga as unknown as RequestHandler);
}
