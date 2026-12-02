import { GraphQLError, NoSchemaIntrospectionCustomRule } from 'graphql';
import { usePersistedOperations } from '@graphql-yoga/plugin-persisted-operations';
import { eq, type SQL } from 'drizzle-orm';
import type { Express, Request, RequestHandler, Response } from 'express';
import { createSchema, createYoga, type Plugin } from 'graphql-yoga';
import type pg from 'pg';
import { StationId } from '@teleward/monitoring-protocol';
import * as z from 'zod/mini';
import type { AccessTokenVerifier } from '@teleward/identity';
import {
	clinicalStores,
	type ClinicalStore,
	type Compartment,
} from '../../infrastructure/persistence/clinical-store.js';
import { createDatabase } from '../../infrastructure/persistence/database.js';
import { acknowledgeAlert, listAlerts, MAX_ALERTS, type AlertRow } from '../../monitoring/alerts.js';
import { decodeCursor, DEFAULT_PAGE_SIZE, encodeCursor, PageSize } from '../../infrastructure/persistence/paging.js';
import { clinicalEncounters, clinicalObservations } from '../../infrastructure/persistence/schema.js';
import { accessTokenOf, compartmentOf, READ_SCOPES, WRITE_SCOPE } from './compartment.js';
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
		observationId: ID!
		severity: String!
		code: String!
		value: String!
		unit: String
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
	type Query {
		patients(first: Int, after: String): PatientConnection!
		encounters(first: Int, after: String, patientId: ID): EncounterConnection!
		observations(first: Int, after: String, patientId: ID): ObservationConnection!
		"The newest Alerts of a Station, newest first. Needs the user/*.read scope."
		alerts(stationId: String!, first: Int): [Alert!]!
	}
	type Mutation {
		"Acknowledges an Alert as the signed-in user. Needs the user/*.write scope. Acknowledging twice keeps the first acknowledger."
		acknowledgeAlert(id: ID!): Alert!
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

const AlertArgs = z.object({
	stationId: StationId,
	first: z.nullish(PageSize),
});
const AcknowledgeArgs = z.object({ id: z.uuid() });

function alertToGraphql(alert: AlertRow) {
	return {
		...alert,
		acknowledgedAt: alert.acknowledgedAt?.toISOString() ?? null,
		createdAt: alert.createdAt.toISOString(),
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

/** Alerts are ward-wide clinical data: a clinician scope reads them, a patient scope never does. */
function requireClinician(context: Context, scope: 'user/*.read' | typeof WRITE_SCOPE) {
	const token = accessTokenOf(context.res);
	if (!token.scopes.has(scope)) {
		throw new GraphQLError(`The access token lacks the ${scope} scope.`, { extensions: { code: 'FORBIDDEN' } });
	}
	return token;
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
	const db = createDatabase(pool);
	const stores = clinicalStores(db);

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
				alerts: async (_parent: unknown, args: unknown, context: Context) => {
					requireClinician(context, 'user/*.read');
					const parsed = AlertArgs.safeParse(args);
					if (!parsed.success) throw invalidArgument(String(parsed.error.issues[0]?.path[0] ?? 'arguments'));
					const { stations } = accessTokenOf(context.res);
					// A Station is public knowledge, so a clinician outside it learns nothing but the refusal.
					if (!stations.has(parsed.data.stationId)) {
						throw new GraphQLError('The access token grants no access to this Station.', {
							extensions: { code: 'FORBIDDEN' },
						});
					}
					const alerts = await listAlerts(db, parsed.data.stationId, parsed.data.first ?? MAX_ALERTS);
					return alerts.map(alertToGraphql);
				},
			},
			Mutation: {
				// Who acknowledges comes from the verified token, never from an argument a client could forge.
				acknowledgeAlert: async (_parent: unknown, args: unknown, context: Context) => {
					const token = requireClinician(context, WRITE_SCOPE);
					const parsed = AcknowledgeArgs.safeParse(args);
					if (!parsed.success) throw invalidArgument('id');
					if (!token.subject) {
						throw new GraphQLError('The access token names no user.', { extensions: { code: 'FORBIDDEN' } });
					}
					const result = await acknowledgeAlert(db, parsed.data.id.toLowerCase(), token.subject, token.stations);
					if (!result) throw new GraphQLError('Alert not found.', { extensions: { code: 'NOT_FOUND' } });
					return alertToGraphql(result.alert);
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

	// Same gates as /fhir, in the same order: rate limit (in preAuth), then the verified access token, then the
	// resolvers. The gate only asks for some clinical scope, so a token that holds just `user/*.write` can reach the
	// acknowledge mutation; each resolver then enforces the exact scope its operation needs (reads fail closed in
	// `compartmentFrom` and `requireClinician`).
	app.use(
		'/graphql',
		...preAuth,
		requireScope(accessTokens, [...READ_SCOPES, WRITE_SCOPE]),
		yoga as unknown as RequestHandler,
	);
}
