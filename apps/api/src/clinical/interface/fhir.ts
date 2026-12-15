import type { Express, RequestHandler, Response } from 'express';
import * as z from 'zod/mini';
import {
	ALL_RECORDS,
	compartmentOf,
	type Compartment,
	type Encounter,
	type NewEncounter,
	type NewObservation,
	type NewPatient,
	type Observation,
	type Patient,
} from '@teleward/domain';
import type { AccessTokenVerifier } from '@teleward/identity';
import { accessTokenOf, READ_SCOPES, WRITE_SCOPE } from '../../interface/http/access-token.js';
import {
	fhirErrorHandler,
	fhirNotFound,
	issuePaths,
	ResourceId,
	sendFhir,
	sendOutcome,
} from '../../interface/http/fhir-outcome.js';
import { baseUrl, nextUrl } from '../../interface/http/fhir-bundle.js';
import { etagOf, parseIfMatch } from '../../interface/http/if-match.js';
import { pgError } from '../../interface/http/pg-error.js';
import { requireScope } from '../../interface/http/require-scope.js';
import { APPOINTMENT_CAPABILITY, registerAppointmentFhirRoutes } from '../../scheduling/interface/fhir-appointment.js';
import type { SchedulingModule } from '../../scheduling/module.js';
import { decodeCursor, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../../shared/paging.js';
import { encounterLinkFailures, observationLinkFailures } from '../application/links.js';
import type { EncounterFilter, ObservationFilter, PatientFilter } from '../application/ports.js';
import type { Records } from '../application/records.js';
import type { ClinicalModule } from '../module.js';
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
	ObservationBody,
	ObservationSearch,
	PatientBody,
	PatientSearch,
} from './fhir-schemas.js';

/** PostgreSQL error codes this api turns into a 400 instead of a 500. */
const FOREIGN_KEY_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';
const DATA_EXCEPTION_CLASS = '22';

interface Resource<
	Rec extends { id: string; version: number },
	New,
	Body extends { id?: string | undefined },
	Search,
	Filter,
> {
	type: 'Patient' | 'Encounter' | 'Observation';
	records: Records<Rec, New, Filter>;
	body: z.ZodMiniType<Body>;
	search: z.ZodMiniType<Search>;
	searchParams: readonly string[];
	toFhir(record: Rec): unknown;
	/** The values a validated body stores. */
	values(body: Body): New;
	/** What a validated search narrows on. */
	filter(search: Search): Filter;
	/** Links the new values must keep to other records; returns the failing element paths. */
	check?(values: New): Promise<string[]>;
}

const patientReferenceId = (value: string): string => value.slice(value.indexOf('/') + 1).toLowerCase();

export function registerFhirRoutes(
	app: Express,
	accessTokens: AccessTokenVerifier,
	clinical: ClinicalModule,
	scheduling: SchedulingModule,
): void {
	const guard = (scopes: string | readonly string[]) => requireScope(accessTokens, scopes, sendOutcome);
	const read = guard(READ_SCOPES);
	const write = guard(WRITE_SCOPE);

	const patients: Resource<
		Patient,
		NewPatient,
		z.output<typeof PatientBody>,
		z.output<typeof PatientSearch>,
		PatientFilter
	> = {
		type: 'Patient',
		records: clinical.patients,
		body: PatientBody,
		search: PatientSearch,
		searchParams: ['name'],
		toFhir: patientToFhir,
		values: patientValues,
		filter: (search): PatientFilter => ({ nameContains: search.name }),
	};
	const encounters: Resource<
		Encounter,
		NewEncounter,
		z.output<typeof EncounterBody>,
		z.output<typeof EncounterSearch>,
		EncounterFilter
	> = {
		type: 'Encounter',
		records: clinical.encounters,
		body: EncounterBody,
		search: EncounterSearch,
		searchParams: ['patient', 'status'],
		toFhir: encounterToFhir,
		values: encounterValues,
		check: (values) =>
			encounterLinkFailures(values, async (id) => (await scheduling.reads.findAppointment(id))?.patientId),
		filter: (search): EncounterFilter => ({
			patientId: search.patient ? patientReferenceId(search.patient) : undefined,
			status: search.status,
		}),
	};
	const observations: Resource<
		Observation,
		NewObservation,
		z.output<typeof ObservationBody>,
		z.output<typeof ObservationSearch>,
		ObservationFilter
	> = {
		type: 'Observation',
		// A new Observation is also a Ward event and may raise an Alert: the module stores it through Monitoring.
		records: clinical.observations,
		body: ObservationBody,
		search: ObservationSearch,
		searchParams: ['patient', 'code'],
		toFhir: observationToFhir,
		values: observationValues,
		filter: (search): ObservationFilter => ({
			patientId: search.patient ? patientReferenceId(search.patient) : undefined,
			code: search.code,
		}),
		check: (values) =>
			observationLinkFailures(values, async (id) => (await clinical.encounters.find(id, ALL_RECORDS))?.patientId),
	};

	app.get('/fhir/metadata', read, (_req, res) => {
		sendFhir(res, 200, capabilityStatement([patients, encounters, observations], [APPOINTMENT_CAPABILITY]));
	});

	registerResource(app, patients, read, write);
	registerResource(app, encounters, read, write);
	registerResource(app, observations, read, write);
	registerAppointmentFhirRoutes(app, scheduling, accessTokens);

	// Unknown FHIR paths and every error (body parser, routes) answer as OperationOutcome, ahead of the generic
	// problem handler.
	app.use('/fhir', fhirNotFound);
	app.use('/fhir', fhirErrorHandler);
}

function capabilityStatement(
	resources: ReadonlyArray<{ type: string; searchParams: readonly string[] }>,
	extra: readonly object[],
): unknown {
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
				resource: resources
					.map((resource) => ({
						type: resource.type,
						versioning: 'versioned',
						interaction: ['read', 'search-type', 'create', 'update'].map((code) => ({ code })),
						updateCreate: false,
						searchParam: resource.searchParams.map((name) => ({
							name,
							type: name === 'patient' ? 'reference' : 'string',
						})),
					}))
					.concat(extra as never[]),
			},
		],
	};
}

function registerResource<
	Rec extends { id: string; version: number },
	New,
	Body extends { id?: string | undefined },
	Search extends { _count?: string | undefined; _cursor?: string | undefined },
	Filter,
>(app: Express, resource: Resource<Rec, New, Body, Search, Filter>, read: RequestHandler, write: RequestHandler): void {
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
		const filter = resource.filter(search.data);
		const size = count === undefined ? DEFAULT_PAGE_SIZE : Math.min(Number(count), MAX_PAGE_SIZE);
		const [page, total] = await Promise.all([
			resource.records.list(filter, scope, { size, ...(cursor ? { after: cursor } : {}) }),
			resource.records.count(filter, scope),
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
		const row = id.success ? await resource.records.find(id.data.toLowerCase(), scope) : undefined;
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
		const values = resource.values(body.data);
		const failed = body.data.id === undefined ? await resource.check?.(values) : ['id'];
		if (failed?.length) {
			sendOutcome(res, 400, `Invalid ${resource.type} resource.`, failed);
			return;
		}
		try {
			const row = await resource.records.create(values);
			sendFhir(res, 201, resource.toFhir(row), { Location: `${path}/${row.id}`, ETag: etagOf(row.version) });
		} catch (error) {
			if (!rejectBadWrite(res, resource.type, error)) throw error;
		}
	});

	app.put(`${path}/:id`, write, async (req, res) => {
		const compartment = compartmentOrForbid(res);
		if (!compartment) return;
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
		const values = resource.values(body.data);
		const failed = await resource.check?.(values);
		if (failed?.length) {
			sendOutcome(res, 400, `Invalid ${resource.type} resource.`, failed);
			return;
		}
		try {
			const result = await resource.records.update(id.data.toLowerCase(), values, ifMatch, compartment);
			if (result.outcome === 'updated') {
				sendFhir(res, 200, resource.toFhir(result.record), { ETag: etagOf(result.record.version) });
			} else if (result.outcome === 'version-mismatch') {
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
		const constraint = failure.constraint ?? '';
		const element = constraint.includes('encounter_id')
			? 'encounter'
			: constraint.includes('appointment')
				? 'appointment'
				: 'subject';
		sendOutcome(res, 400, 'The referenced resource does not exist.', [element]);
		return true;
	}
	if (failure?.code === UNIQUE_VIOLATION) {
		sendOutcome(res, 409, `The ${type} conflicts with one that is stored.`);
		return true;
	}
	if (failure?.code?.startsWith(DATA_EXCEPTION_CLASS)) {
		sendOutcome(res, 400, `Invalid ${type} resource.`);
		return true;
	}
	return false;
}
