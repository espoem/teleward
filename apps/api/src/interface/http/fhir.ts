import { and, eq, ilike, type SQL } from 'drizzle-orm';
import type { Express, Request, RequestHandler, Response } from 'express';
import type pg from 'pg';
import * as z from 'zod/mini';
import type { AccessTokenVerifier } from '../../infrastructure/identity/access-token.js';
import {
	clinicalStores,
	type ClinicalStore,
	type Compartment,
	type EncounterRow,
	type ObservationRow,
	type PatientRow,
} from '../../infrastructure/persistence/clinical-store.js';
import { createDatabase } from '../../infrastructure/persistence/database.js';
import { decodeCursor, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../../infrastructure/persistence/paging.js';
import { clinicalEncounters, clinicalObservations, clinicalPatients } from '../../infrastructure/persistence/schema.js';
import { accessTokenOf, compartmentOf, READ_SCOPES, WRITE_SCOPE } from './compartment.js';
import { fhirErrorHandler, fhirNotFound, sendFhir, sendOutcome } from './fhir-outcome.js';
import {
	encounterToFhir,
	encounterValues,
	observationToFhir,
	observationValues,
	patientToFhir,
	patientValues,
} from './fhir-mappers.js';
import {
	EncounterBody,
	EncounterSearch,
	issuePaths,
	ObservationBody,
	ObservationSearch,
	PatientBody,
	PatientSearch,
	ResourceId,
} from './fhir-schemas.js';
import { etagOf, parseIfMatch } from './if-match.js';
import { requireScope } from './require-scope.js';
import { raiseAlert as raiseAlertTx } from '../../infrastructure/persistence/monitoring-store.js';
import { evaluateThreshold, parseObservationValue, DEFAULT_THRESHOLDS } from '../../monitoring/thresholds.js';
import { broadcast } from '../../monitoring/broadcaster.js';

/** PostgreSQL error codes this api turns into a 400 instead of a 500. */
const FOREIGN_KEY_VIOLATION = '23503';
const DATA_EXCEPTION_CLASS = '22';

/** The PostgreSQL error inside whatever drizzle wrapped around it. */
function pgError(error: unknown): { code?: string; constraint?: string } | undefined {
	for (let current = error, depth = 0; typeof current === 'object' && current !== null && depth < 4; depth++) {
		if ('code' in current && typeof current.code === 'string') return current as { code: string; constraint?: string };
		current = 'cause' in current ? current.cause : undefined;
	}
	return undefined;
}

interface Resource<Row extends { id: string; version: number }, Body extends { id?: string | undefined }, Search> {
	type: 'Patient' | 'Encounter' | 'Observation';
	store: ClinicalStore<Row>;
	body: z.ZodMiniType<Body>;
	search: z.ZodMiniType<Search>;
	searchParams: readonly string[];
	toFhir(row: Row): unknown;
	values(body: Body): Record<string, unknown>;
	/** The WHERE conditions a validated search adds. */
	filters(search: Search): SQL | undefined;
	/** Extra checks a body must pass before it is stored; returns the failing element paths. */
	check?(body: Body, compartment: Compartment): Promise<string[]>;
	/** Called after a successful create, for side effects such as threshold evaluation. */
	onCreated?(row: Row): void | Promise<void>;
}

const patientReferenceId = (value: string): string => value.slice(value.indexOf('/') + 1).toLowerCase();

export function registerFhirRoutes(app: Express, pool: pg.Pool, accessTokens: AccessTokenVerifier): void {
	const stores = clinicalStores(createDatabase(pool));
	const guard = (scopes: string | readonly string[]) => requireScope(accessTokens, scopes, sendOutcome);
	const read = guard(READ_SCOPES);
	const write = guard(WRITE_SCOPE);

	const patients: Resource<PatientRow, z.output<typeof PatientBody>, z.output<typeof PatientSearch>> = {
		type: 'Patient',
		store: stores.patients,
		body: PatientBody,
		search: PatientSearch,
		searchParams: ['name'],
		toFhir: patientToFhir,
		values: patientValues,
		filters: (search) => (search.name ? ilike(clinicalPatients.name, `%${escapeLike(search.name)}%`) : undefined),
	};
	const encounters: Resource<EncounterRow, z.output<typeof EncounterBody>, z.output<typeof EncounterSearch>> = {
		type: 'Encounter',
		store: stores.encounters,
		body: EncounterBody,
		search: EncounterSearch,
		searchParams: ['patient', 'status'],
		toFhir: encounterToFhir,
		values: encounterValues,
		filters: (search) =>
			and(
				search.patient ? eq(clinicalEncounters.patientId, patientReferenceId(search.patient)) : undefined,
				search.status ? eq(clinicalEncounters.status, search.status) : undefined,
			),
	};
	const observations: Resource<ObservationRow, z.output<typeof ObservationBody>, z.output<typeof ObservationSearch>> = {
		type: 'Observation',
		store: stores.observations,
		body: ObservationBody,
		search: ObservationSearch,
		searchParams: ['patient', 'code'],
		toFhir: observationToFhir,
		values: observationValues,
		filters: (search) =>
			and(
				search.patient ? eq(clinicalObservations.patientId, patientReferenceId(search.patient)) : undefined,
				search.code ? eq(clinicalObservations.code, search.code) : undefined,
			),
		onCreated: async (row) => {
			const db = createDatabase(pool);
			// Durable per-ward sequence for SSE replay of the Observation.
			await db.transaction(async (tx: any) => {
				const { monitoringWardEvents } = await import('../../infrastructure/persistence/schema.js');
				const { eq: eqFn, sql } = await import('drizzle-orm');
				const [max] = await tx
					.select({ max: sql`coalesce(max(${monitoringWardEvents.seq}),0)` })
					.from(monitoringWardEvents)
					.where(eqFn(monitoringWardEvents.stationId, 'default'));
				const seq = Number(max?.max ?? 0) + 1;
				await tx.insert(monitoringWardEvents).values({
					stationId: 'default',
					seq,
					eventType: 'observation',
					payload: {
						id: row.id,
						type: 'observation',
						code: row.code,
						value: row.value,
						unit: row.unit,
						patientId: row.patientId,
						createdAt: row.createdAt,
					},
				});
				broadcast('default', 'observation', String(seq), {
					id: row.id,
					type: 'observation',
					code: row.code,
					value: row.value,
					unit: row.unit,
					patientId: row.patientId,
					createdAt: row.createdAt,
				});
				const numeric = parseObservationValue(row.value);
				const severity = numeric === null ? null : evaluateThreshold(DEFAULT_THRESHOLDS, row.code, numeric);
				if (severity) {
					const alert = await raiseAlertTx(tx, {
						stationId: 'default',
						severity,
						message: `${row.code} ${row.value}${row.unit ? ' ' + row.unit : ''}`,
					});
					broadcast('default', 'alert', String(alert.seq ?? seq + 1), {
						id: alert.id,
						type: 'alert',
						severity: alert.severity,
						message: alert.message,
						stationId: alert.stationId,
						bedId: alert.bedId,
					});
				}
			});
		},
		// An Observation of an Encounter belongs to that Encounter's Patient.
		async check(body) {
			if (!body.encounter) return [];
			const encounter = await stores.encounters.get(patientReferenceId(body.encounter.reference), { kind: 'all' });
			return encounter && encounter.patientId !== patientReferenceId(body.subject.reference) ? ['encounter'] : [];
		},
	};

	app.get('/fhir/metadata', read, (_req, res) => {
		sendFhir(res, 200, capabilityStatement([patients, encounters, observations]));
	});

	registerResource(app, patients, read, write);
	registerResource(app, encounters, read, write);
	registerResource(app, observations, read, write);

	// Unknown FHIR paths and every error (body parser, routes) answer as OperationOutcome, ahead of the generic
	// problem handler.
	app.use('/fhir', fhirNotFound);
	app.use('/fhir', fhirErrorHandler);
}

/** Escapes the LIKE wildcards, so a search for `50%` finds `50%` and not everything. */
function escapeLike(value: string): string {
	return value.replace(/[\\%_]/g, '\\$&');
}

function capabilityStatement(resources: ReadonlyArray<Resource<any, any, any>>): unknown {
	return {
		resourceType: 'CapabilityStatement',
		status: 'active',
		date: '2026-11-29',
		kind: 'instance',
		fhirVersion: '4.0.1',
		format: ['application/fhir+json'],
		rest: [
			{
				mode: 'server',
				resource: resources.map((resource) => ({
					type: resource.type,
					versioning: 'versioned',
					interaction: ['read', 'search-type', 'create', 'update'].map((code) => ({ code })),
					updateCreate: false,
					searchParam: resource.searchParams.map((name) => ({
						name,
						type: name === 'patient' ? 'reference' : 'string',
					})),
				})),
			},
		],
	};
}

function registerResource<
	Row extends { id: string; version: number },
	Body extends { id?: string | undefined },
	Search extends { _count?: string | undefined; _cursor?: string | undefined },
>(app: Express, resource: Resource<Row, Body, Search>, read: RequestHandler, write: RequestHandler): void {
	const path = `/fhir/${resource.type}`;

	app.get(path, read, async (req, res) => {
		const scope = compartmentOrForbid(res);
		if (!scope) return;
		const search = resource.search.safeParse(req.query);
		const { _count: count, _cursor: token } = search.success ? search.data : {};
		const cursor = token === undefined ? undefined : decodeCursor(token);
		if (!search.success || (token !== undefined && cursor === undefined)) {
			sendOutcome(res, 400, 'Invalid search parameters.', search.success ? ['_cursor'] : issuePaths(search.error));
			return;
		}
		const filters = resource.filters(search.data);
		const size = count === undefined ? DEFAULT_PAGE_SIZE : Math.min(Number(count), MAX_PAGE_SIZE);
		const [page, total] = await Promise.all([
			resource.store.page(filters, scope, { size, ...(cursor ? { after: cursor } : {}) }),
			resource.store.count(filters, scope),
		]);
		const base = baseUrl(req);
		sendFhir(res, 200, {
			resourceType: 'Bundle',
			type: 'searchset',
			total,
			link: [
				{ relation: 'self', url: `${base}${req.originalUrl}` },
				...(page.hasNextPage ? [{ relation: 'next', url: nextUrl(req, base, page.endCursor!) }] : []),
			],
			// A Bundle without matches carries no `entry` at all; an empty array is invalid FHIR.
			...(page.rows.length > 0
				? {
						entry: page.rows.map((row) => ({
							fullUrl: `${base}${path}/${row.id}`,
							resource: resource.toFhir(row),
							search: { mode: 'match' },
						})),
					}
				: {}),
		});
	});

	app.get(`${path}/:id`, read, async (req, res) => {
		const scope = compartmentOrForbid(res);
		if (!scope) return;
		const id = ResourceId.safeParse(req.params['id']);
		// Outside the compartment is "not found" too, so a patient token cannot probe for other ids.
		const row = id.success ? await resource.store.get(id.data.toLowerCase(), scope) : undefined;
		if (!row) {
			sendOutcome(res, 404, `${resource.type} not found.`);
			return;
		}
		sendFhir(res, 200, resource.toFhir(row), { ETag: etagOf(row.version) });
	});

	app.post(path, write, async (req, res) => {
		const body = resource.body.safeParse(req.body);
		if (!body.success) {
			sendOutcome(res, 400, `Invalid ${resource.type} resource.`, issuePaths(body.error));
			return;
		}
		// The server assigns the id of a new resource; one in the body is a client mistake, not a request to honour.
		const failed = body.data.id === undefined ? await resource.check?.(body.data, { kind: 'all' }) : ['id'];
		if (failed?.length) {
			sendOutcome(res, 400, `Invalid ${resource.type} resource.`, failed);
			return;
		}
		try {
			const row = await resource.store.insert(resource.values(body.data));
			await resource.onCreated?.(row);
			sendFhir(res, 201, resource.toFhir(row), { Location: `${path}/${row.id}`, ETag: etagOf(row.version) });
		} catch (error) {
			if (!rejectBadWrite(res, resource.type, error)) throw error;
		}
	});

	app.put(`${path}/:id`, write, async (req, res) => {
		const id = ResourceId.safeParse(req.params['id']);
		if (!id.success) {
			sendOutcome(res, 404, `${resource.type} not found.`);
			return;
		}
		// A blind overwrite loses a concurrent edit, so updates must say which version they replace (RFC 6585 428).
		const ifMatch = parseIfMatch(req.get('if-match'));
		if (ifMatch.kind === 'missing') {
			sendOutcome(res, 428, 'An update must send If-Match with the ETag of the version it replaces.');
			return;
		}
		if (ifMatch.kind === 'invalid') {
			sendOutcome(res, 400, 'If-Match is not * or a list of entity-tags.');
			return;
		}
		const body = resource.body.safeParse(req.body);
		if (!body.success || (body.data.id !== undefined && body.data.id.toLowerCase() !== id.data.toLowerCase())) {
			sendOutcome(res, 400, `Invalid ${resource.type} resource.`, body.success ? ['id'] : issuePaths(body.error));
			return;
		}
		const failed = await resource.check?.(body.data, { kind: 'all' });
		if (failed?.length) {
			sendOutcome(res, 400, `Invalid ${resource.type} resource.`, failed);
			return;
		}
		try {
			const rowId = id.data.toLowerCase();
			const row = await resource.store.update(rowId, resource.values(body.data), ifMatch);
			if (row) {
				sendFhir(res, 200, resource.toFhir(row), { ETag: etagOf(row.version) });
			} else if (await resource.store.exists(rowId)) {
				sendOutcome(res, 412, 'If-Match does not match the current version.');
			} else {
				sendOutcome(res, 404, `${resource.type} not found.`);
			}
		} catch (error) {
			if (!rejectBadWrite(res, resource.type, error)) throw error;
		}
	});
}

/** The compartment of the verified token, or a 403 when it has none (a patient token without a linked Patient). */
function compartmentOrForbid(res: Response): Compartment | undefined {
	const found = compartmentOf(accessTokenOf(res));
	if (!found) sendOutcome(res, 403, 'The access token is not linked to a Patient.');
	return found;
}

/** Answers 400 for a write PostgreSQL refused because of the data, and returns whether it did. */
function rejectBadWrite(res: Response, type: string, error: unknown): boolean {
	const failure = pgError(error);
	if (failure?.code === FOREIGN_KEY_VIOLATION) {
		const element = failure.constraint?.includes('encounter_id') ? 'encounter' : 'subject';
		sendOutcome(res, 400, 'The referenced resource does not exist.', [element]);
		return true;
	}
	if (failure?.code?.startsWith(DATA_EXCEPTION_CLASS)) {
		sendOutcome(res, 400, `Invalid ${type} resource.`);
		return true;
	}
	return false;
}

function baseUrl(req: Request): string {
	return `${req.protocol}://${req.get('host')}`;
}

/** The request URL with `_cursor` pointing at the next page; `_count` and the filters stay. */
function nextUrl(req: Request, base: string, cursor: string): string {
	const url = new URL(req.originalUrl, base);
	url.searchParams.set('_cursor', cursor);
	return url.toString();
}
