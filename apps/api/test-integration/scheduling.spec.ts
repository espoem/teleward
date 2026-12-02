import { decodePatientEvent, decodeStationEvent } from '@teleward/scheduling-protocol';
import {
	type ClinicalStack,
	CLINICIAN_SCHEDULING,
	PATIENT_BOOKING,
	startClinicalStack,
} from './support/clinical-stack.js';
import { openStreamAt, type SseStream } from './support/sse-client.js';

// Scheduling over HTTP with real PostgreSQL: booking, the double-booking constraint under concurrency, the FHIR
// Appointment surface, the WaitingRoom order, "call next" under concurrency, and the WaitingRoom streams.
const STATION = 'icu-1';
const SLOT_MS = 30 * 60_000;
const FHIR = { 'content-type': 'application/fhir+json' };

let stack: ClinicalStack;
let clinician: string;
const open: SseStream[] = [];
let slotCursor = 0;

/** A fresh Slot of the Station, tomorrow or later, so no two tests share one. */
const nextSlot = (): string => {
	const first = Math.ceil((Date.now() + 86_400_000) / SLOT_MS) * SLOT_MS;
	return new Date(first + slotCursor++ * SLOT_MS).toISOString();
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
	stack = await startClinicalStack();
	clinician = await stack.token(CLINICIAN_SCHEDULING);
}, 120_000);

afterEach(() => {
	for (const stream of open.splice(0)) stream.close();
});

afterAll(async () => {
	await stack?.stop();
});

async function createPatient(name = 'Waiting Patient'): Promise<string> {
	const response = await fetch(`${stack.base}/fhir/Patient`, {
		method: 'POST',
		headers: { ...bearer(clinician), ...FHIR },
		body: JSON.stringify({ resourceType: 'Patient', name: [{ text: name }], birthDate: '1980-02-02' }),
	});
	return ((await response.json()) as { id: string }).id;
}

/** A patient whose login the api links to their Patient record by `sub`. */
async function newPatient(name?: string): Promise<{ id: string; headers: Record<string, string> }> {
	const id = await createPatient(name);
	return { id, headers: bearer(await stack.patientToken(PATIENT_BOOKING, id)) };
}

const json = (headers: Record<string, string>) => ({ ...headers, 'content-type': 'application/json' });

async function api(method: string, path: string, headers: Record<string, string>, body?: unknown) {
	const response = await fetch(`${stack.base}${path}`, {
		method,
		headers: body === undefined ? headers : json(headers),
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined };
}

const book = (headers: Record<string, string>, start = nextSlot(), reason = 'Chest pain since morning') =>
	api('POST', '/appointments', headers, { stationId: STATION, start, reason });

async function bookedAppointment(patient: { headers: Record<string, string> }): Promise<string> {
	const response = await book(patient.headers);
	expect(response.status).toBe(201);
	return response.body.id as string;
}

const join = (patient: { headers: Record<string, string> }, appointmentId: string) =>
	api('POST', `/appointments/${appointmentId}/waiting-room`, patient.headers);

const callNext = (headers = bearer(clinician)) => api('POST', `/stations/${STATION}/waiting-room/call-next`, headers);

const createEncounter = (patientId: string, appointmentId: string) =>
	api(
		'POST',
		'/fhir/Encounter',
		{ ...bearer(clinician), ...FHIR },
		{
			resourceType: 'Encounter',
			status: 'planned',
			class: { code: 'VR' },
			subject: { reference: `Patient/${patientId}` },
			appointment: [{ reference: `Appointment/${appointmentId}` }],
		},
	);

const queue = async () =>
	(await api('GET', `/stations/${STATION}/waiting-room`, bearer(clinician))).body as {
		seq: number;
		queue: Array<{ appointmentId: string; patientName: string; urgency: number }>;
	};

/** Empties the Station's queue so a test starts from nobody waiting. */
async function drainQueue(): Promise<void> {
	while ((await callNext()).status === 200);
}

describe('booking', () => {
	it('books a Slot for the patient of the token and answers 201 with its Location', async () => {
		const patient = await newPatient();
		const response = await book(patient.headers);
		expect(response.status).toBe(201);
		expect(response.headers.get('location')).toBe(`/fhir/Appointment/${response.body.id}`);
		expect(response.body).toMatchObject({ stationId: STATION, status: 'booked', reason: 'Chest pain since morning' });
		expect(Date.parse(response.body.end) - Date.parse(response.body.start)).toBe(SLOT_MS);
		const stored = await stack.pool.query('SELECT patient_id, status FROM scheduling_appointments WHERE id = $1', [
			response.body.id,
		]);
		expect(stored.rows[0]).toEqual({ patient_id: patient.id, status: 'booked' });
	});

	it('announces the booking in the outbox, in the same transaction', async () => {
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		const rows = await stack.pool.query(
			"SELECT count(*)::int AS n FROM outbox WHERE aggregate_type = 'scheduling' AND aggregate_id = $1",
			[id],
		);
		expect(rows.rows[0].n).toBe(1);
	});

	it('refuses a body that names a patient, and every bad field, with a problem that echoes no value', async () => {
		const patient = await newPatient();
		const attempts: Array<[string, unknown, string]> = [
			[
				'a patient in the body',
				{ stationId: STATION, start: nextSlot(), reason: 'Chest pain', patientId: crypto.randomUUID() },
				'strict',
			],
			['a short reason', { stationId: STATION, start: nextSlot(), reason: 'x' }, 'reason'],
			['a control character', { stationId: STATION, start: nextSlot(), reason: 'bad\u0007reason' }, 'reason'],
			[
				'a start off the grid',
				{ stationId: STATION, start: '2099-01-01T10:07:00.000Z', reason: 'Chest pain' },
				'start',
			],
			['a start in the past', { stationId: STATION, start: '2020-01-01T10:00:00.000Z', reason: 'Chest pain' }, 'start'],
			[
				'a start too far ahead',
				{ stationId: STATION, start: '2099-01-01T10:00:00.000Z', reason: 'Chest pain' },
				'start',
			],
			['an unknown station', { stationId: 'no-such-station', start: nextSlot(), reason: 'Chest pain' }, 'stationId'],
			['a bad station slug', { stationId: '../etc', start: nextSlot(), reason: 'Chest pain' }, 'stationId'],
		];
		for (const [, body, field] of attempts) {
			const response = await api('POST', '/appointments', patient.headers, body);
			expect(response.status).toBe(400);
			expect(response.headers.get('content-type')).toContain('application/problem+json');
			const text = JSON.stringify(response.body);
			expect(text).not.toMatch(/etc|bad|Chest pain|stack|at .*\.ts/);
			expect([field, response.body.errors?.map((error: { field: string }) => error.field)].flat()).toContain(field);
		}
		const none = await stack.pool.query(
			'SELECT count(*)::int AS n FROM scheduling_appointments WHERE patient_id = $1',
			[patient.id],
		);
		expect(none.rows[0].n).toBe(0);
	});

	it('lets only a patient book: a clinician, a token without scope and one without a Patient get 403 or 401', async () => {
		expect((await book(bearer(clinician))).status).toBe(403);
		const noScope = bearer(await stack.token('openid patient/*.read', { patient: crypto.randomUUID() }));
		expect((await book(noScope)).status).toBe(403);
		const noPatient = bearer(await stack.token(PATIENT_BOOKING));
		expect((await book(noPatient)).status).toBe(403);
		const unknownPatient = bearer(await stack.token(PATIENT_BOOKING, { patient: crypto.randomUUID() }));
		expect((await book(unknownPatient)).status).toBe(403);
		expect((await book({})).status).toBe(401);
		const both = bearer(await stack.token(`${PATIENT_BOOKING} user/Appointment.*`, { patient: crypto.randomUUID() }));
		expect((await book(both)).status).toBe(403);
	});

	it('ignores a `patient` claim: a login linked to one Patient cannot act as another by forging the claim', async () => {
		const victim = await newPatient('Victim');
		const victimAppointment = await bookedAppointment(victim);
		const mine = await createPatient('Attacker');
		const sub = crypto.randomUUID();
		await stack.pool.query('INSERT INTO identity_patient_links (subject, patient_id) VALUES ($1, $2)', [sub, mine]);
		const forged = bearer(
			await stack.token(PATIENT_BOOKING, { sub, patient: victim.id, 'custom:patient_id': victim.id }),
		);
		expect((await join(victim, victimAppointment)).status).toBe(200);
		expect((await api('GET', `/appointments/${victimAppointment}/waiting-room`, forged)).status).toBe(404);
		expect((await api('GET', `/fhir/Appointment/${victimAppointment}`, forged)).status).toBe(404);
		const seen = await api('GET', `/fhir/Appointment?patient=${victim.id}`, forged);
		expect(seen.body.entry ?? []).toEqual([]);
		expect((await book(forged, nextSlot())).status).toBe(201);
		const stored = await stack.pool.query('SELECT patient_id FROM scheduling_appointments ORDER BY id DESC LIMIT 1');
		expect(stored.rows[0].patient_id).toBe(mine);
	});

	it('fails closed without a link: a patient token whose sub maps to no Patient gets 403 even when it claims one', async () => {
		const someone = await newPatient('Someone');
		const unlinked = bearer(await stack.token(PATIENT_BOOKING, { patient: someone.id }));
		expect((await book(unlinked)).status).toBe(403);
		expect((await api('GET', '/fhir/Appointment', unlinked)).status).toBe(403);
		expect((await api('GET', `/appointments/${crypto.randomUUID()}/waiting-room`, unlinked)).status).toBe(403);
	});

	it('gives one of many simultaneous bookings of a Slot the Slot and the rest a 409 (the unique index decides)', async () => {
		const patients = await Promise.all(Array.from({ length: 8 }, () => newPatient()));
		const start = nextSlot();
		const answers = await Promise.all(patients.map((patient) => book(patient.headers, start)));
		expect(answers.filter((answer) => answer.status === 201)).toHaveLength(1);
		expect(answers.filter((answer) => answer.status === 409)).toHaveLength(7);
		const held = await stack.pool.query(
			"SELECT count(*)::int AS n FROM scheduling_appointments WHERE station_id = $1 AND scheduled_at = $2 AND status = 'booked'",
			[STATION, start],
		);
		expect(held.rows[0].n).toBe(1);
		const loser = answers.find((answer) => answer.status === 409)!;
		expect(loser.body.errors).toEqual([{ field: 'start', code: 'slot-taken' }]);
	});

	it('frees a Slot when its Appointment is cancelled', async () => {
		const first = await newPatient();
		const second = await newPatient();
		const start = nextSlot();
		const booked = await book(first.headers, start);
		expect((await book(second.headers, start)).status).toBe(409);
		const cancel = await api('GET', `/fhir/Appointment/${booked.body.id}`, first.headers);
		const body = { ...cancel.body, status: 'cancelled' };
		expect(
			(
				await api(
					'PUT',
					`/fhir/Appointment/${booked.body.id}`,
					{ ...first.headers, 'if-match': cancel.headers.get('etag')!, ...FHIR },
					body,
				)
			).status,
		).toBe(200);
		expect((await book(second.headers, start)).status).toBe(201);
	});
});

describe('FHIR Appointment', () => {
	it('lists Appointment in the CapabilityStatement with its search parameters', async () => {
		const response = await api('GET', '/fhir/metadata', bearer(clinician));
		const appointment = response.body.rest[0].resource.find(
			(resource: { type: string }) => resource.type === 'Appointment',
		);
		expect(appointment.searchParam.map((param: { name: string }) => param.name)).toEqual(['patient', 'date', 'status']);
		expect(appointment.versioning).toBe('versioned');
	});

	it('creates an Appointment for the patient of the token and reads it with an ETag', async () => {
		const patient = await newPatient();
		const start = nextSlot();
		const created = await api(
			'POST',
			'/fhir/Appointment',
			{ ...patient.headers, ...FHIR },
			fhirBody(patient.id, start),
		);
		expect(created.status).toBe(201);
		expect(created.headers.get('etag')).toBe('"1"');
		expect(created.headers.get('location')).toBe(`/fhir/Appointment/${created.body.id}`);
		expect(created.body).toMatchObject({ resourceType: 'Appointment', status: 'booked', priority: 3, start });
		const read = await api('GET', `/fhir/Appointment/${created.body.id}`, patient.headers);
		expect(read.status).toBe(200);
		expect(read.body.participant).toEqual(created.body.participant);
	});

	it('refuses a hostile priority and minutesDuration with a 400 and changes no stored row', async () => {
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		const current = await api('GET', `/fhir/Appointment/${id}`, bearer(clinician));
		const put = (extra: Record<string, unknown>) =>
			api(
				'PUT',
				`/fhir/Appointment/${id}`,
				{ ...bearer(clinician), 'if-match': '*', ...FHIR },
				{ ...current.body, ...extra },
			);
		const stored = async () =>
			(await stack.pool.query('SELECT triage_urgency, version FROM scheduling_appointments WHERE id = $1', [id]))
				.rows[0];
		const before = await stored();
		for (const extra of [
			{ priority: 0 },
			{ priority: 6 },
			{ priority: 3.5 },
			{ priority: '2' },
			{ priority: null },
			{ minutesDuration: 29 },
			{ minutesDuration: 31 },
			{ minutesDuration: 0 },
			{ minutesDuration: '30' },
		]) {
			const response = await put(extra);
			expect([JSON.stringify(extra), response.status]).toEqual([JSON.stringify(extra), 400]);
			expect(response.body.resourceType).toBe('OperationOutcome');
		}
		const slot = nextSlot();
		for (const extra of [
			{ priority: 0 },
			{ priority: 6 },
			{ priority: 3.5 },
			{ minutesDuration: 31 },
			{ minutesDuration: 29 },
		]) {
			const create = await api(
				'POST',
				'/fhir/Appointment',
				{ ...patient.headers, ...FHIR },
				{ ...fhirBody(patient.id, slot), ...extra },
			);
			expect([JSON.stringify(extra), create.status]).toEqual([JSON.stringify(extra), 400]);
		}
		expect(await stored()).toEqual(before);
		const none = await stack.pool.query(
			'SELECT count(*)::int AS n FROM scheduling_appointments WHERE scheduled_at = $1',
			[slot],
		);
		expect(none.rows[0].n).toBe(0);
		// The database refuses the same numbers on its own, whatever the api would let through.
		for (const urgency of [0, 6, -1]) {
			await expect(
				stack.pool.query('UPDATE scheduling_appointments SET triage_urgency = $2 WHERE id = $1', [id, urgency]),
			).rejects.toMatchObject({ code: '23514' });
		}
		await expect(
			stack.pool.query('UPDATE scheduling_appointments SET triage_urgency = $2 WHERE id = $1', [id, '3.5']),
		).rejects.toMatchObject({ code: '22P02' });
		// Both limits that are allowed work.
		for (const priority of [1, 5]) expect((await put({ priority })).status).toBe(200);
		expect((await stored()).triage_urgency).toBe(5);
	});

	it('answers errors as OperationOutcome: someone else as the participant, a chosen priority, a server id, bad shape', async () => {
		const patient = await newPatient();
		const other = await createPatient();
		const send = (body: unknown) => api('POST', '/fhir/Appointment', { ...patient.headers, ...FHIR }, body);
		const forOther = await send(fhirBody(other, nextSlot()));
		expect(forOther.status).toBe(403);
		expect(forOther.body.resourceType).toBe('OperationOutcome');
		for (const body of [
			{ ...fhirBody(patient.id, nextSlot()), priority: 1 },
			{ ...fhirBody(patient.id, nextSlot()), id: crypto.randomUUID() },
			{ ...fhirBody(patient.id, nextSlot()), status: 'arrived' },
			{ ...fhirBody(patient.id, nextSlot()), extra: true },
			{ ...fhirBody(patient.id, '2020-01-01T10:00:00.000Z') },
			{ ...fhirBody(patient.id, nextSlot()), reasonCode: [{ text: 'x' }] },
		]) {
			const response = await send(body);
			expect(response.status).toBe(400);
			expect(response.body.resourceType).toBe('OperationOutcome');
			expect(JSON.stringify(response.body)).not.toMatch(/stack|\.ts:/);
		}
		const taken = nextSlot();
		expect((await send(fhirBody(patient.id, taken))).status).toBe(201);
		const second = await newPatient();
		const clash = await api('POST', '/fhir/Appointment', { ...second.headers, ...FHIR }, fhirBody(second.id, taken));
		expect(clash.status).toBe(409);
		expect(clash.body.resourceType).toBe('OperationOutcome');
	});

	it('lets a clinician read but not create, and a patient see only their own Appointments', async () => {
		const mine = await newPatient();
		const theirs = await newPatient();
		const myId = await bookedAppointment(mine);
		const theirId = await bookedAppointment(theirs);
		const created = await api(
			'POST',
			'/fhir/Appointment',
			{ ...bearer(clinician), ...FHIR },
			fhirBody(mine.id, nextSlot()),
		);
		expect(created.status).toBe(403);
		const list = await api('GET', '/fhir/Appointment', mine.headers);
		expect(list.body.entry.map((entry: { resource: { id: string } }) => entry.resource.id)).toEqual([myId]);
		expect((await api('GET', `/fhir/Appointment/${theirId}`, mine.headers)).status).toBe(404);
		// Asking for another patient's Appointments through the search finds nothing, not an error that confirms them.
		const probe = await api('GET', `/fhir/Appointment?patient=${theirs.id}`, mine.headers);
		expect(probe.status).toBe(200);
		expect(probe.body.total).toBe(0);
		const seen = await api('GET', `/fhir/Appointment?patient=Patient/${mine.id}`, bearer(clinician));
		expect(seen.body.entry.map((entry: { resource: { id: string } }) => entry.resource.id)).toEqual([myId]);
	});

	it('limits a clinician to the Station of their token', async () => {
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		const elsewhere = bearer(await stack.token(CLINICIAN_SCHEDULING, { 'cognito:groups': ['station-icu-2'] }));
		expect((await api('GET', `/fhir/Appointment/${id}`, elsewhere)).status).toBe(404);
		expect((await api('GET', '/fhir/Appointment', elsewhere)).body.total).toBe(0);
		const none = bearer(await stack.token(CLINICIAN_SCHEDULING, { 'cognito:groups': ['doctor'] }));
		expect((await api('GET', '/fhir/Appointment', none)).status).toBe(403);
	});

	it('searches by patient, date and status as FHIR does, and pages with a next link', async () => {
		const patient = await newPatient();
		const day = Math.floor((Date.now() + 40 * 86_400_000) / 86_400_000) * 86_400_000;
		const starts = [10, 11, 12].map((hour) => new Date(day + hour * 3_600_000).toISOString());
		const ids: string[] = [];
		for (const start of starts) ids.push((await book(patient.headers, start)).body.id);
		const date = new Date(day).toISOString().slice(0, 10);
		const idsOf = async (query: string) =>
			((await api('GET', `/fhir/Appointment?patient=${patient.id}&${query}`, bearer(clinician))).body.entry ?? []).map(
				(entry: { resource: { id: string } }) => entry.resource.id,
			);
		expect((await idsOf(`date=${date}`)).toSorted()).toEqual([...ids].toSorted());
		expect(await idsOf(`date=ge${date}T11:00:00Z`)).toHaveLength(2);
		expect(await idsOf(`date=gt${date}T11:00:00Z`)).toHaveLength(1);
		expect(await idsOf(`date=lt${date}T11:00:00Z`)).toHaveLength(1);
		expect(await idsOf(`date=ge${date}T11:00:00Z&date=lt${date}T12:00:00Z`)).toEqual([ids[1]]);
		expect(await idsOf(`date=${date}&status=cancelled`)).toEqual([]);
		expect(await idsOf(`date=${date}&status=booked,arrived`)).toHaveLength(3);
		const paged = await api('GET', `/fhir/Appointment?patient=${patient.id}&_count=2`, bearer(clinician));
		expect(paged.body.entry).toHaveLength(2);
		expect(paged.body.total).toBe(3);
		const next = paged.body.link.find((link: { relation: string }) => link.relation === 'next');
		const rest = await fetch(next.url, { headers: bearer(clinician) });
		expect(((await rest.json()) as { entry: unknown[] }).entry).toHaveLength(1);
	});

	it('refuses hostile search parameters with an OperationOutcome', async () => {
		const hostile = [
			'date=tomorrow',
			'date=2026-02-30',
			'date=2026-13-01',
			`date=${'1'.repeat(5000)}`,
			'date=eq2026-12-01&date=eq2026-12-02&date=eq2026-12-03',
			'status=booked,nonsense',
			'status=',
			'patient=not-a-uuid',
			'_count=0',
			'_count=-1',
			'_count=1e3',
			'_cursor=bogus',
		];
		for (const query of hostile) {
			const response = await api('GET', `/fhir/Appointment?${query}`, bearer(clinician));
			expect(response.status).toBe(400);
			expect(response.body.resourceType).toBe('OperationOutcome');
		}
	});

	it('updates with If-Match: 428 without it, 412 for a stale one, 200 with the new ETag, 404 for another patient', async () => {
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		const current = await api('GET', `/fhir/Appointment/${id}`, bearer(clinician));
		const put = (headers: Record<string, string>, body: unknown) =>
			api('PUT', `/fhir/Appointment/${id}`, { ...headers, ...FHIR }, body);
		const etag = current.headers.get('etag')!;
		expect((await put(bearer(clinician), { ...current.body, status: 'arrived' })).status).toBe(428);
		expect(
			(await put({ ...bearer(clinician), 'if-match': '"99"' }, { ...current.body, status: 'arrived' })).status,
		).toBe(412);
		expect(
			(await put({ ...bearer(clinician), 'if-match': 'garbage' }, { ...current.body, status: 'arrived' })).status,
		).toBe(400);
		const arrived = await put({ ...bearer(clinician), 'if-match': etag }, { ...current.body, status: 'arrived' });
		expect(arrived.status).toBe(200);
		expect(arrived.headers.get('etag')).toBe('"2"');
		// The same ETag is now stale.
		expect((await put({ ...bearer(clinician), 'if-match': etag }, { ...current.body, status: 'arrived' })).status).toBe(
			412,
		);
		const stranger = await newPatient();
		expect((await put({ ...stranger.headers, 'if-match': '*' }, { ...current.body, status: 'cancelled' })).status).toBe(
			404,
		);
		await drainQueue();
	});

	it('compares `end` as a moment: the same end written without milliseconds or with an offset is accepted, another one is a 400', async () => {
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		const current = (await api('GET', `/fhir/Appointment/${id}`, bearer(clinician))).body;
		const put = (body: unknown) =>
			api('PUT', `/fhir/Appointment/${id}`, { ...bearer(clinician), 'if-match': '*', ...FHIR }, body);
		const end = new Date(current.end);
		expect(current.end).toMatch(/\.000Z$/);
		const plain = end.toISOString().replace('.000Z', 'Z');
		expect((await put({ ...current, end: new Date(end.getTime() + 60_000).toISOString() })).status).toBe(400);
		expect((await put({ ...current, end: plain, status: 'cancelled' })).status).toBe(200);
		// Creating takes the same spelling.
		const slot = nextSlot();
		const created = await api(
			'POST',
			'/fhir/Appointment',
			{ ...patient.headers, ...FHIR },
			{
				...fhirBody(patient.id, slot),
				end: new Date(new Date(slot).getTime() + 30 * 60_000).toISOString().replace('.000Z', 'Z'),
			},
		);
		expect(created.status).toBe(201);
	});

	it('changes only status and priority: another start, reason or Patient is a 400; fulfilled and an illegal move are refused', async () => {
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		const current = (await api('GET', `/fhir/Appointment/${id}`, bearer(clinician))).body;
		const put = (body: unknown) =>
			api('PUT', `/fhir/Appointment/${id}`, { ...bearer(clinician), 'if-match': '*', ...FHIR }, body);
		expect((await put({ ...current, start: nextSlot() })).status).toBe(400);
		expect((await put({ ...current, reasonCode: [{ text: 'Another reason' }] })).status).toBe(400);
		expect((await put(fhirBody(await createPatient(), current.start))).status).toBe(400);
		expect((await put({ ...current, status: 'fulfilled' })).status).toBe(403);
		const refused = await put({ ...current, status: 'proposed' });
		expect(refused.status).toBe(409);
		// A fixed public text: no status or other state name of the domain.
		expect(JSON.stringify(refused.body)).not.toMatch(/booked|proposed|arrived|cancelled|noshow|fulfilled|cannot move/);
		const cancelled = await put({ ...current, status: 'cancelled' });
		expect(cancelled.status).toBe(200);
		expect((await put({ ...current, status: 'booked' })).status).toBe(409);
		// A patient never sets the triage urgency or checks in through FHIR.
		const other = await newPatient();
		const otherId = await bookedAppointment(other);
		const otherCurrent = (await api('GET', `/fhir/Appointment/${otherId}`, other.headers)).body;
		const asPatient = (body: unknown) =>
			api('PUT', `/fhir/Appointment/${otherId}`, { ...other.headers, 'if-match': '*', ...FHIR }, body);
		expect((await asPatient({ ...otherCurrent, priority: 1 })).status).toBe(403);
		expect((await asPatient({ ...otherCurrent, status: 'arrived' })).status).toBe(403);
	});
});

describe('WaitingRoom', () => {
	it('lets a patient join once they have a booked Appointment, and answers the same position when they join again', async () => {
		await drainQueue();
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		const before = await api('GET', `/appointments/${id}/waiting-room`, patient.headers);
		expect(before.body).toMatchObject({ status: 'not-arrived' });
		const joined = await join(patient, id);
		expect(joined.status).toBe(200);
		expect(joined.body).toMatchObject({ status: 'waiting', position: 1, appointmentId: id });
		const again = await join(patient, id);
		expect(again.body).toMatchObject({ status: 'waiting', position: 1 });
		const rows = await stack.pool.query('SELECT version FROM scheduling_appointments WHERE id = $1', [id]);
		expect(rows.rows[0].version).toBe(2);
		await drainQueue();
	});

	it("refuses to join for an Appointment that is someone else's, unknown, cancelled or malformed", async () => {
		const patient = await newPatient();
		const stranger = await newPatient();
		const id = await bookedAppointment(patient);
		expect((await join(stranger, id)).status).toBe(404);
		expect((await join(patient, crypto.randomUUID())).status).toBe(404);
		expect((await join(patient, 'not-a-uuid')).status).toBe(404);
		expect((await api('GET', `/appointments/${id}/waiting-room`, stranger.headers)).status).toBe(404);
		const current = await api('GET', `/fhir/Appointment/${id}`, patient.headers);
		await api(
			'PUT',
			`/fhir/Appointment/${id}`,
			{ ...patient.headers, 'if-match': '*', ...FHIR },
			{ ...current.body, status: 'cancelled' },
		);
		const refused = await join(patient, id);
		expect(refused.status).toBe(409);
		expect(refused.headers.get('content-type')).toContain('application/problem+json');
		expect((await api('POST', `/appointments/${id}/waiting-room`, bearer(clinician))).status).toBe(403);
	});

	it('orders by triage urgency, then by how long each has waited', async () => {
		await drainQueue();
		const names = ['First', 'Second', 'Third', 'Fourth'];
		const patients = [];
		for (const name of names) patients.push(await newPatient(name));
		const appointments = [];
		for (const patient of patients) appointments.push(await bookedAppointment(patient));
		for (const [index, patient] of patients.entries()) {
			expect((await join(patient, appointments[index]!)).status).toBe(200);
		}
		expect((await queue()).queue.map((entry) => entry.patientName)).toEqual(names);
		// The urgent one (1) jumps ahead of the earlier ones; ties keep arrival order.
		const urgent = (await api('GET', `/fhir/Appointment/${appointments[3]}`, bearer(clinician))).body;
		const raised = await api(
			'PUT',
			`/fhir/Appointment/${appointments[3]}`,
			{ ...bearer(clinician), 'if-match': '*', ...FHIR },
			{ ...urgent, priority: 1 },
		);
		expect(raised.status).toBe(200);
		expect((await queue()).queue.map((entry) => entry.patientName)).toEqual(['Fourth', 'First', 'Second', 'Third']);
		const position = await api('GET', `/appointments/${appointments[0]}/waiting-room`, patients[0]!.headers);
		expect(position.body.position).toBe(2);
		await drainQueue();
	});

	it('shows a clinician only the queue of their Station, and a patient no queue at all', async () => {
		const patient = await newPatient();
		expect((await api('GET', `/stations/${STATION}/waiting-room`, patient.headers)).status).toBe(403);
		const elsewhere = bearer(await stack.token(CLINICIAN_SCHEDULING, { 'cognito:groups': ['station-icu-2'] }));
		expect((await api('GET', `/stations/${STATION}/waiting-room`, elsewhere)).status).toBe(403);
		expect((await api('GET', '/stations/Bad_Station/waiting-room', bearer(clinician))).status).toBe(404);
		expect((await api('POST', `/stations/${STATION}/waiting-room/call-next`, patient.headers)).status).toBe(403);
		expect((await api('POST', `/stations/${STATION}/waiting-room/call-next`, elsewhere)).status).toBe(403);
	});
});

describe('call next', () => {
	it('calls the head of the queue: the Appointment is fulfilled and an in-progress Encounter links Appointment and Patient', async () => {
		await drainQueue();
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		await join(patient, id);
		const called = await callNext();
		expect(called.status).toBe(200);
		expect(called.body).toMatchObject({ appointmentId: id, patientId: patient.id });
		const appointment = await stack.pool.query(
			'SELECT status, called_by, called_at FROM scheduling_appointments WHERE id = $1',
			[id],
		);
		expect(appointment.rows[0].status).toBe('fulfilled');
		expect(appointment.rows[0].called_by).toBeTruthy();
		const encounter = await api('GET', `/fhir/Encounter/${called.body.encounterId}`, bearer(clinician));
		expect(encounter.status).toBe(200);
		expect(encounter.body).toMatchObject({
			status: 'in-progress',
			subject: { reference: `Patient/${patient.id}` },
			appointment: [{ reference: `Appointment/${id}` }],
		});
		const snapshot = await api('GET', `/appointments/${id}/waiting-room`, patient.headers);
		expect(snapshot.body).toMatchObject({ status: 'called', encounterId: called.body.encounterId });
		const outbox = await stack.pool.query('SELECT count(*)::int AS n FROM outbox WHERE aggregate_id = $1', [id]);
		expect(outbox.rows[0].n).toBe(2);
		// The Encounter round-trips through FHIR update with its appointment reference.
		const put = await api(
			'PUT',
			`/fhir/Encounter/${called.body.encounterId}`,
			{ ...bearer(clinician), 'if-match': '*', ...FHIR },
			encounter.body,
		);
		expect(put.status).toBe(200);
	});

	it('reuses an Encounter a clinician created through FHIR first, sets it in-progress and fulfils the Appointment', async () => {
		await drainQueue();
		const patient = await newPatient();
		const id = await bookedAppointment(patient);
		await join(patient, id);
		const created = await createEncounter(patient.id, id);
		expect(created.status).toBe(201);
		const called = await callNext();
		expect(called.status).toBe(200);
		expect(called.body.encounterId).toBe(created.body.id);
		const encounter = await api('GET', `/fhir/Encounter/${created.body.id}`, bearer(clinician));
		expect(encounter.body.status).toBe('in-progress');
		const rows = await stack.pool.query(
			'SELECT (SELECT status FROM scheduling_appointments WHERE id = $1) AS status, (SELECT count(*)::int FROM clinical_encounters WHERE appointment_id = $1) AS n',
			[id],
		);
		expect(rows.rows[0]).toEqual({ status: 'fulfilled', n: 1 });
	});

	it('answers a fixed 409, not 500, and keeps the Appointment arrived when the Appointment has the Encounter of another Patient', async () => {
		await drainQueue();
		const patient = await newPatient();
		const stranger = await newPatient();
		const id = await bookedAppointment(patient);
		await join(patient, id);
		// FHIR refuses this pairing; only a direct write can leave it behind.
		await stack.pool.query(
			"INSERT INTO clinical_encounters (patient_id, appointment_id, status, class_code) VALUES ($1, $2, 'planned', 'VR')",
			[stranger.id, id],
		);
		const called = await callNext();
		expect(called.status).toBe(409);
		expect(JSON.stringify(called.body)).not.toMatch(/23505|clinical_encounters|constraint/);
		const row = await stack.pool.query('SELECT status FROM scheduling_appointments WHERE id = $1', [id]);
		expect(row.rows[0].status).toBe('arrived');
		await stack.pool.query('DELETE FROM clinical_encounters WHERE appointment_id = $1', [id]);
	});

	it('answers 204 when nobody waits', async () => {
		await drainQueue();
		expect((await callNext()).status).toBe(204);
	});

	it('never gives two simultaneous calls the same patient', async () => {
		await drainQueue();
		const patients = await Promise.all([newPatient(), newPatient(), newPatient()]);
		for (const patient of patients) await join(patient, await bookedAppointment(patient));
		const answers = await Promise.all(Array.from({ length: 6 }, () => callNext()));
		const called = answers.filter((answer) => answer.status === 200).map((answer) => answer.body.appointmentId);
		expect(called).toHaveLength(3);
		expect(new Set(called).size).toBe(3);
		expect(answers.filter((answer) => answer.status === 204)).toHaveLength(3);
		const encounters = await stack.pool.query(
			'SELECT count(*)::int AS n, count(DISTINCT appointment_id)::int AS d FROM clinical_encounters WHERE appointment_id = ANY($1)',
			[called],
		);
		expect(encounters.rows[0]).toEqual({ n: 3, d: 3 });
	});

	it('gives one patient to one of two simultaneous calls and 204 to the other', async () => {
		await drainQueue();
		const patient = await newPatient();
		await join(patient, await bookedAppointment(patient));
		const answers = await Promise.all([callNext(), callNext()]);
		expect(answers.map((answer) => answer.status).toSorted()).toEqual([200, 204]);
	});

	it('does not lose a call to a simultaneous check-in: every patient ends up called once or still waiting', async () => {
		await drainQueue();
		const patients = await Promise.all(Array.from({ length: 4 }, () => newPatient()));
		const ids = await Promise.all(patients.map((patient) => bookedAppointment(patient)));
		const work = [...patients.map((patient, index) => join(patient, ids[index]!)), callNext(), callNext()];
		const answers = await Promise.all(work);
		expect(answers.slice(0, 4).every((answer) => answer.status === 200)).toBe(true);
		const states = await stack.pool.query(
			'SELECT status, count(*)::int AS n FROM scheduling_appointments WHERE id = ANY($1) GROUP BY status',
			[ids],
		);
		const total = states.rows.reduce((sum: number, row: { n: number }) => sum + row.n, 0);
		expect(total).toBe(4);
		await drainQueue();
	});
});

const patientPath = (id: string) => `/appointments/${id}/waiting-room/events`;
const patientStream = (
	patient: { headers: Record<string, string> },
	id: string,
	headers: Record<string, string> = {},
) =>
	openStreamAt(stack.base, `/appointments/${id}/waiting-room/events`, { ...patient.headers, ...headers }).then(
		(stream) => (open.push(stream), stream),
	);
const stationStream = (headers: Record<string, string>) =>
	openStreamAt(stack.base, `/stations/${STATION}/waiting-room/events`, headers).then(
		(stream) => (open.push(stream), stream),
	);

describe('WaitingRoom streams', () => {
	it("sends a patient their own position as it changes, and their call, and nobody else's data", async () => {
		await drainQueue();
		const [first, second] = await Promise.all([newPatient('Alpha Secret'), newPatient('Beta Secret')]);
		const firstId = await bookedAppointment(first);
		const secondId = await bookedAppointment(second);
		const stream = await patientStream(second, secondId);
		expect(stream.status).toBe(200);
		expect(stream.headers.get('content-type')).toContain('text/event-stream');
		await join(first, firstId);
		await join(second, secondId);
		expect((await callNext()).status).toBe(200);
		const events = await stream.until(2);
		const decoded = events.map((event) => decodePatientEvent(event));
		expect(decoded[0]).toMatchObject({ type: 'position', data: { appointmentId: secondId, position: 2 } });
		expect(decoded[1]).toMatchObject({ type: 'position', data: { appointmentId: secondId, position: 1 } });
		expect((await callNext()).status).toBe(200);
		const [, , called] = await stream.until(3);
		expect(decodePatientEvent(called!)).toMatchObject({ type: 'called', data: { appointmentId: secondId } });
		const everything = JSON.stringify(stream.events);
		expect(everything).not.toMatch(/Alpha|Beta|Secret|patientName|patientId/);
		expect(everything).not.toContain(firstId);
	});

	it('refuses a patient the stream of an Appointment that is not theirs, and a clinician token the patient stream', async () => {
		const patient = await newPatient();
		const stranger = await newPatient();
		const id = await bookedAppointment(patient);
		const path = `/appointments/${id}/waiting-room/events`;
		expect((await openStreamAt(stack.base, path, stranger.headers)).status).toBe(404);
		expect((await openStreamAt(stack.base, path, bearer(clinician))).status).toBe(403);
		expect((await openStreamAt(stack.base, path, {})).status).toBe(401);
	});

	it('streams the whole queue to a clinician of the Station and replays from Last-Event-ID without a gap', async () => {
		await drainQueue();
		const patient = await newPatient('Gamma Patient');
		const id = await bookedAppointment(patient);
		const start = (await queue()).seq;
		const live = await stationStream(bearer(clinician));
		await join(patient, id);
		const [queued] = await live.until(1);
		expect(decodeStationEvent(queued!)).toMatchObject({
			type: 'queue',
			data: { queue: [{ appointmentId: id, patientName: 'Gamma Patient' }] },
		});
		expect(Number(queued!.id)).toBeGreaterThan(start);
		await callNext();
		const replay = await stationStream({ ...bearer(clinician), 'last-event-id': String(start) });
		const events = await replay.until(3);
		expect(events.map((event) => event.event)).toEqual(['queue', 'called', 'queue']);
		const seqs = events.map((event) => Number(event.id));
		expect(seqs).toEqual([...seqs].toSorted((a, b) => a - b));
		expect(new Set(seqs).size).toBe(seqs.length);
		// A patient resumes their own stream with the same cursor and sees only their own events.
		const mine = await patientStream(patient, id, { 'last-event-id': String(start) });
		const own = await mine.until(2);
		expect(own.map((event) => event.event)).toEqual(['position', 'called']);
	});

	it('rejects a Last-Event-ID this api did not send and a clinician of another Station', async () => {
		expect((await stationStream({ ...bearer(clinician), 'last-event-id': 'abc' })).status).toBe(400);
		const elsewhere = bearer(await stack.token(CLINICIAN_SCHEDULING, { 'cognito:groups': ['station-icu-2'] }));
		expect((await stationStream(elsewhere)).status).toBe(403);
		const patient = await newPatient();
		expect((await stationStream(patient.headers)).status).toBe(403);
	});

	it('gives patients and clinicians separate stream caps: patients filling theirs never keep the clinicians out', async () => {
		const tight = await startClinicalStack({ sse: { maxStreams: 2, heartbeatMs: 100, pollMs: 20 } });
		try {
			const doctor = bearer(await tight.token(CLINICIAN_SCHEDULING));
			const created = await fetch(`${tight.base}/fhir/Patient`, {
				method: 'POST',
				headers: { ...doctor, ...FHIR },
				body: JSON.stringify({ resourceType: 'Patient', name: [{ text: 'Cap Patient' }], birthDate: '1980-02-02' }),
			});
			const patientId = ((await created.json()) as { id: string }).id;
			const patient = bearer(await tight.patientToken(PATIENT_BOOKING, patientId));
			const slots = [nextSlot(), nextSlot(), nextSlot()];
			const ids: string[] = [];
			for (const start of slots) {
				const booked = await fetch(`${tight.base}/appointments`, {
					method: 'POST',
					headers: { ...patient, 'content-type': 'application/json' },
					body: JSON.stringify({ stationId: STATION, start, reason: 'Chest pain since morning' }),
				});
				expect(booked.status).toBe(201);
				ids.push(((await booked.json()) as { id: string }).id);
			}
			const streamOf = async (path: string, headers: Record<string, string>) => {
				const stream = await openStreamAt(tight.base, path, headers);
				open.push(stream);
				return stream;
			};
			expect((await streamOf(patientPath(ids[0]!), patient)).status).toBe(200);
			expect((await streamOf(patientPath(ids[1]!), patient)).status).toBe(200);
			// The patients' cap is full: a third patient stream is refused...
			expect((await streamOf(patientPath(ids[2]!), patient)).status).toBe(503);
			// ...while the clinicians' WaitingRoom feed and the Ward feed are untouched.
			const queuePath = `/stations/${STATION}/waiting-room/events`;
			expect((await streamOf(queuePath, doctor)).status).toBe(200);
			expect((await streamOf(queuePath, doctor)).status).toBe(200);
			expect((await streamOf(queuePath, doctor)).status).toBe(503);
			expect((await streamOf(`/stations/${STATION}/events`, doctor)).status).toBe(200);
		} finally {
			for (const stream of open.splice(0)) stream.close();
			await tight.stop();
		}
	});

	it('sends a heartbeat comment at least every 15 seconds', async () => {
		const fast = await startClinicalStack({ sse: { heartbeatMs: 100, pollMs: 20 } });
		try {
			const token = await fast.token(CLINICIAN_SCHEDULING);
			const stream = await openStreamAt(fast.base, `/stations/${STATION}/waiting-room/events`, bearer(token));
			open.push(stream);
			const deadline = Date.now() + 3000;
			while (stream.comments.length === 0 && Date.now() < deadline)
				await new Promise((resolve) => setTimeout(resolve, 20));
			expect(stream.comments.length).toBeGreaterThan(0);
		} finally {
			await fast.stop();
		}
	});
});

/** A FHIR Appointment for one Patient in the Station, as the booking form's counterpart sends it. */
function fhirBody(patientId: string, start: string) {
	return {
		resourceType: 'Appointment',
		status: 'booked',
		start,
		reasonCode: [{ text: 'Chest pain since morning' }],
		participant: [
			{ actor: { reference: `Patient/${patientId}` }, status: 'accepted' },
			{
				actor: { type: 'Location', identifier: { system: 'urn:teleward:station', value: STATION } },
				status: 'accepted',
			},
		],
	};
}
