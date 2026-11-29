import type { Request, RequestHandler, Response } from 'express';
import { createDatabase } from '../../infrastructure/persistence/database.js';
import { clinicalEncounters, clinicalObservations, clinicalPatients } from '../../infrastructure/persistence/schema.js';
import { eq } from 'drizzle-orm';
import * as z from 'zod/mini';

const CreatePatient = z.object({
	resourceType: z.literal('Patient'),
	name: z.optional(z.array(z.object({ text: z.optional(z.string()) }))),
	birthDate: z.optional(z.string()),
});

const CreateEncounter = z.object({
	resourceType: z.literal('Encounter'),
	status: z.optional(z.string()),
	class: z.optional(z.object({ code: z.optional(z.string()) })),
	subject: z.optional(z.object({ reference: z.optional(z.string()) })),
	period: z.optional(z.object({ start: z.optional(z.string()), end: z.optional(z.string()) })),
	reasonCode: z.optional(z.array(z.object({ text: z.optional(z.string()) }))),
});

const CreateObservation = z.object({
	resourceType: z.literal('Observation'),
	status: z.optional(z.string()),
	code: z.optional(z.object({ text: z.optional(z.string()) })),
	subject: z.optional(z.object({ reference: z.optional(z.string()) })),
	encounter: z.optional(z.object({ reference: z.optional(z.string()) })),
	effectiveDateTime: z.optional(z.string()),
	valueString: z.optional(z.string()),
	valueQuantity: z.optional(z.object({ value: z.optional(z.number()), unit: z.optional(z.string()) })),
});

function etag(version: number): string {
	return `"${version}"`;
}

function sendFhir(res: Response, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
	for (const [key, value] of Object.entries(extraHeaders)) res.set(key, value);
	res.status(status).type('application/fhir+json').json(body);
}

function operationOutcome(severity: 'error' | 'warning', code: string, diagnostics: string): unknown {
	return {
		resourceType: 'OperationOutcome',
		issue: [{ severity, code, diagnostics }],
	};
}

function patientToResource(row: typeof clinicalPatients.$inferSelect): fhir4.Patient {
	return {
		resourceType: 'Patient',
		id: row.id,
		meta: { versionId: String(row.version), lastUpdated: row.updatedAt.toISOString() },
		name: [{ text: row.name }],
		birthDate: row.birthDate,
	} as fhir4.Patient;
}

function encounterToResource(row: typeof clinicalEncounters.$inferSelect): fhir4.Encounter {
	return {
		resourceType: 'Encounter',
		id: row.id,
		meta: { versionId: String(row.version), lastUpdated: row.updatedAt.toISOString() },
		status: row.status,
		class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: row.classCode },
		subject: { reference: `Patient/${row.patientId}` },
		...(row.startedAt
			? { period: { start: row.startedAt.toISOString(), ...(row.endedAt ? { end: row.endedAt.toISOString() } : {}) } }
			: {}),
		...(row.reason ? { reasonCode: [{ text: row.reason }] } : {}),
	} as fhir4.Encounter;
}

function observationToResource(row: typeof clinicalObservations.$inferSelect): fhir4.Observation {
	return {
		resourceType: 'Observation',
		id: row.id,
		meta: { versionId: String(row.version), lastUpdated: row.updatedAt.toISOString() },
		status: row.status,
		code: { text: row.code },
		subject: { reference: `Patient/${row.patientId}` },
		...(row.encounterId ? { encounter: { reference: `Encounter/${row.encounterId}` } } : {}),
		effectiveDateTime: row.effectiveAt.toISOString(),
		...(row.value !== null ? { valueString: row.value } : {}),
		...(row.unit ? { valueQuantity: { value: Number(row.value), unit: row.unit } } : {}),
	} as fhir4.Observation;
}

function baseUrl(req: Request): string {
	return `${req.protocol}://${req.get('host')}`;
}

export function registerFhirRoutes(
	app: import('express').Express,
	pool: import('pg').Pool,
	accessTokens: import('../../infrastructure/identity/access-token.js').AccessTokenVerifier | undefined,
	requireScopeFn: (verify: any, scope: string) => RequestHandler,
): void {
	const db = () => createDatabase(pool);
	const guard = (scope: string): RequestHandler =>
		accessTokens ? requireScopeFn(accessTokens, scope) : (_req, _res, next) => next();

	// CapabilityStatement
	app.get('/fhir/metadata', guard('user/*.read'), async (req, res) => {
		const capability: unknown = {
			resourceType: 'CapabilityStatement',
			status: 'active',
			date: new Date().toISOString().slice(0, 10),
			kind: 'instance',
			fhirVersion: '4.0.1',
			format: ['application/fhir+json'],
			rest: [
				{
					mode: 'server',
					resource: [
						{
							type: 'Patient',
							interaction: [{ code: 'read' }, { code: 'search-type' }, { code: 'create' }, { code: 'update' }],
						},
						{
							type: 'Encounter',
							interaction: [{ code: 'read' }, { code: 'search-type' }, { code: 'create' }, { code: 'update' }],
						},
						{
							type: 'Observation',
							interaction: [{ code: 'read' }, { code: 'search-type' }, { code: 'create' }, { code: 'update' }],
						},
					],
				},
			],
		};
		sendFhir(res, 200, capability);
	});

	// Patient
	app.get('/fhir/Patient', guard('user/*.read'), async (req, res) => {
		const rows = await db().select().from(clinicalPatients);
		const filtered = req.query.name
			? rows.filter((r) => r.name.toLowerCase().includes(String(req.query.name).toLowerCase()))
			: rows;
		const resources = filtered.map(patientToResource);
		sendFhir(res, 200, {
			resourceType: 'Bundle',
			type: 'searchset',
			total: resources.length,
			entry: resources.map((r) => ({
				fullUrl: `${baseUrl(req)}/fhir/Patient/${r.id}`,
				resource: r,
				search: { mode: 'match' },
			})),
		});
	});

	app.get('/fhir/Patient/:id', guard('user/*.read'), async (req, res) => {
		const [row] = await db()
			.select()
			.from(clinicalPatients)
			.where((eq as any)(clinicalPatients.id, req.params.id));
		if (!row) {
			sendFhir(res, 404, operationOutcome('error', 'not-found', `Patient ${req.params.id} not found.`));
			return;
		}
		sendFhir(res, 200, patientToResource(row), { ETag: etag(row.version) });
	});

	app.post('/fhir/Patient', guard('user/*.read'), async (req, res) => {
		const parsed = CreatePatient.safeParse(req.body);
		if (!parsed.success) {
			sendFhir(res, 400, operationOutcome('error', 'invalid', 'Invalid Patient resource.'));
			return;
		}
		const name = parsed.data.name?.[0]?.text ?? 'Unknown';
		const [row] = await db()
			.insert(clinicalPatients)
			.values({ name, birthDate: parsed.data.birthDate ?? '1970-01-01' })
			.returning();
		sendFhir(res, 201, patientToResource(row!), { Location: `/fhir/Patient/${row!.id}`, ETag: etag(row!.version) });
	});

	app.put('/fhir/Patient/:id', guard('user/*.read'), async (req, res) => {
		const [current] = await db()
			.select()
			.from(clinicalPatients)
			.where((eq as any)(clinicalPatients.id, req.params.id));
		if (!current) {
			sendFhir(res, 404, operationOutcome('error', 'not-found', `Patient ${req.params.id} not found.`));
			return;
		}
		const ifMatch = req.get('if-match');
		if (ifMatch && ifMatch !== etag(current.version)) {
			sendFhir(res, 412, operationOutcome('error', 'conflict', 'If-Match does not match the current version.'));
			return;
		}
		const parsed = CreatePatient.safeParse(req.body);
		if (!parsed.success) {
			sendFhir(res, 400, operationOutcome('error', 'invalid', 'Invalid Patient resource.'));
			return;
		}
		const name = parsed.data.name?.[0]?.text ?? current.name;
		const [row] = await db()
			.update(clinicalPatients)
			.set({
				name,
				birthDate: parsed.data.birthDate ?? current.birthDate,
				version: current.version + 1,
				updatedAt: new Date(),
			})
			.where((eq as any)(clinicalPatients.id, req.params.id))
			.returning();
		sendFhir(res, 200, patientToResource(row!), { ETag: etag(row!.version) });
	});

	// Encounter
	app.get('/fhir/Encounter', guard('user/*.read'), async (req, res) => {
		let rows = await db().select().from(clinicalEncounters);
		if (req.query.patient) rows = rows.filter((r) => r.patientId === String(req.query.patient).replace('Patient/', ''));
		if (req.query.status) rows = rows.filter((r) => r.status === String(req.query.status));
		const resources = rows.map(encounterToResource);
		sendFhir(res, 200, {
			resourceType: 'Bundle',
			type: 'searchset',
			total: resources.length,
			entry: resources.map((r) => ({
				fullUrl: `${baseUrl(req)}/fhir/Encounter/${r.id}`,
				resource: r,
				search: { mode: 'match' },
			})),
		});
	});

	app.get('/fhir/Encounter/:id', guard('user/*.read'), async (req, res) => {
		const [row] = await db()
			.select()
			.from(clinicalEncounters)
			.where((eq as any)(clinicalEncounters.id, req.params.id));
		if (!row) {
			sendFhir(res, 404, operationOutcome('error', 'not-found', `Encounter ${req.params.id} not found.`));
			return;
		}
		sendFhir(res, 200, encounterToResource(row), { ETag: etag(row.version) });
	});

	app.post('/fhir/Encounter', guard('user/*.read'), async (req, res) => {
		const parsed = CreateEncounter.safeParse(req.body);
		if (!parsed.success) {
			sendFhir(res, 400, operationOutcome('error', 'invalid', 'Invalid Encounter resource.'));
			return;
		}
		const patientId = parsed.data.subject?.reference?.replace('Patient/', '') ?? crypto.randomUUID();
		const [row] = await db()
			.insert(clinicalEncounters)
			.values({
				patientId,
				status: parsed.data.status ?? 'planned',
				classCode: parsed.data.class?.code ?? 'AMB',
				startedAt: parsed.data.period?.start ? new Date(parsed.data.period.start) : null,
				endedAt: parsed.data.period?.end ? new Date(parsed.data.period.end) : null,
				reason: parsed.data.reasonCode?.[0]?.text ?? null,
			})
			.returning();
		sendFhir(res, 201, encounterToResource(row!), { Location: `/fhir/Encounter/${row!.id}`, ETag: etag(row!.version) });
	});

	app.put('/fhir/Encounter/:id', guard('user/*.read'), async (req, res) => {
		const [current] = await db()
			.select()
			.from(clinicalEncounters)
			.where((eq as any)(clinicalEncounters.id, req.params.id));
		if (!current) {
			sendFhir(res, 404, operationOutcome('error', 'not-found', `Encounter ${req.params.id} not found.`));
			return;
		}
		const ifMatch = req.get('if-match');
		if (ifMatch && ifMatch !== etag(current.version)) {
			sendFhir(res, 412, operationOutcome('error', 'conflict', 'If-Match does not match the current version.'));
			return;
		}
		const parsed = CreateEncounter.safeParse(req.body);
		if (!parsed.success) {
			sendFhir(res, 400, operationOutcome('error', 'invalid', 'Invalid Encounter resource.'));
			return;
		}
		const [row] = await db()
			.update(clinicalEncounters)
			.set({
				status: parsed.data.status ?? current.status,
				classCode: parsed.data.class?.code ?? current.classCode,
				startedAt: parsed.data.period?.start ? new Date(parsed.data.period.start) : current.startedAt,
				endedAt: parsed.data.period?.end ? new Date(parsed.data.period.end) : current.endedAt,
				reason: parsed.data.reasonCode?.[0]?.text ?? current.reason,
				version: current.version + 1,
				updatedAt: new Date(),
			})
			.where((eq as any)(clinicalEncounters.id, req.params.id))
			.returning();
		sendFhir(res, 200, encounterToResource(row!), { ETag: etag(row!.version) });
	});

	// Observation
	app.get('/fhir/Observation', guard('user/*.read'), async (req, res) => {
		let rows = await db().select().from(clinicalObservations);
		if (req.query.patient) rows = rows.filter((r) => r.patientId === String(req.query.patient).replace('Patient/', ''));
		if (req.query.code) rows = rows.filter((r) => r.code === String(req.query.code));
		const resources = rows.map(observationToResource);
		sendFhir(res, 200, {
			resourceType: 'Bundle',
			type: 'searchset',
			total: resources.length,
			entry: resources.map((r) => ({
				fullUrl: `${baseUrl(req)}/fhir/Observation/${r.id}`,
				resource: r,
				search: { mode: 'match' },
			})),
		});
	});

	app.get('/fhir/Observation/:id', guard('user/*.read'), async (req, res) => {
		const [row] = await db()
			.select()
			.from(clinicalObservations)
			.where((eq as any)(clinicalObservations.id, req.params.id));
		if (!row) {
			sendFhir(res, 404, operationOutcome('error', 'not-found', `Observation ${req.params.id} not found.`));
			return;
		}
		sendFhir(res, 200, observationToResource(row), { ETag: etag(row.version) });
	});

	app.post('/fhir/Observation', guard('user/*.read'), async (req, res) => {
		const parsed = CreateObservation.safeParse(req.body);
		if (!parsed.success) {
			sendFhir(res, 400, operationOutcome('error', 'invalid', 'Invalid Observation resource.'));
			return;
		}
		const patientId = parsed.data.subject?.reference?.replace('Patient/', '') ?? crypto.randomUUID();
		const encounterId = parsed.data.encounter?.reference?.replace('Encounter/', '');
		const value =
			parsed.data.valueString ??
			(parsed.data.valueQuantity?.value !== undefined ? String(parsed.data.valueQuantity.value) : '');
		const [row] = await db()
			.insert(clinicalObservations)
			.values({
				patientId,
				encounterId: encounterId ?? null,
				code: parsed.data.code?.text ?? 'unknown',
				value,
				unit: parsed.data.valueQuantity?.unit ?? null,
				status: parsed.data.status ?? 'final',
				effectiveAt: parsed.data.effectiveDateTime ? new Date(parsed.data.effectiveDateTime) : new Date(),
			})
			.returning();
		sendFhir(res, 201, observationToResource(row!), {
			Location: `/fhir/Observation/${row!.id}`,
			ETag: etag(row!.version),
		});
	});

	app.put('/fhir/Observation/:id', guard('user/*.read'), async (req, res) => {
		const [current] = await db()
			.select()
			.from(clinicalObservations)
			.where((eq as any)(clinicalObservations.id, req.params.id));
		if (!current) {
			sendFhir(res, 404, operationOutcome('error', 'not-found', `Observation ${req.params.id} not found.`));
			return;
		}
		const ifMatch = req.get('if-match');
		if (ifMatch && ifMatch !== etag(current.version)) {
			sendFhir(res, 412, operationOutcome('error', 'conflict', 'If-Match does not match the current version.'));
			return;
		}
		const parsed = CreateObservation.safeParse(req.body);
		if (!parsed.success) {
			sendFhir(res, 400, operationOutcome('error', 'invalid', 'Invalid Observation resource.'));
			return;
		}
		const value =
			parsed.data.valueString ??
			(parsed.data.valueQuantity?.value !== undefined ? String(parsed.data.valueQuantity.value) : current.value);
		const [row] = await db()
			.update(clinicalObservations)
			.set({
				code: parsed.data.code?.text ?? current.code,
				value,
				unit: parsed.data.valueQuantity?.unit ?? current.unit,
				status: parsed.data.status ?? current.status,
				effectiveAt: parsed.data.effectiveDateTime ? new Date(parsed.data.effectiveDateTime) : current.effectiveAt,
				version: current.version + 1,
				updatedAt: new Date(),
			})
			.where((eq as any)(clinicalObservations.id, req.params.id))
			.returning();
		sendFhir(res, 200, observationToResource(row!), { ETag: etag(row!.version) });
	});
}
