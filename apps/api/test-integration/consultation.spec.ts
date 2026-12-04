import { consultationAccessPath, stationConsultationsPath } from '@teleward/scheduling-protocol';
import {
	type ClinicalStack,
	CLINICIAN_SCHEDULING,
	PATIENT_BOOKING,
	startClinicalStack,
} from './support/clinical-stack.js';

// Who may use the webcam Stream of a consultation: the patient of an in-progress Encounter uploads, a clinician of its
// Station watches, nobody else. The media-gateway asks this route with the caller's own token, so every refusal here
// is a refusal at the gateway. A table of attackers, each against a real Encounter on real PostgreSQL.
const STATION = 'icu-1';
const SLOT_MS = 30 * 60_000;
const NEVER = '019b0f3c-3a2b-7c4d-8e5f-0123456789ab';

let stack: ClinicalStack;
let clinician: string;
let slotCursor = 0;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const nextSlot = (): string =>
	new Date(Math.ceil((Date.now() + 86_400_000) / SLOT_MS) * SLOT_MS + slotCursor++ * SLOT_MS).toISOString();

beforeAll(async () => {
	stack = await startClinicalStack();
	clinician = await stack.token(CLINICIAN_SCHEDULING);
}, 120_000);

afterAll(async () => {
	await stack?.stop();
});

async function api(method: string, path: string, headers: Record<string, string>, body?: unknown) {
	const response = await fetch(`${stack.base}${path}`, {
		method,
		headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	return { status: response.status, body: text ? (JSON.parse(text) as Record<string, any>) : undefined };
}

async function newPatient(): Promise<{ id: string; headers: Record<string, string> }> {
	const created = await fetch(`${stack.base}/fhir/Patient`, {
		method: 'POST',
		headers: { ...bearer(clinician), 'content-type': 'application/fhir+json' },
		body: JSON.stringify({ resourceType: 'Patient', name: [{ text: 'Webcam Patient' }], birthDate: '1980-02-02' }),
	});
	const id = ((await created.json()) as { id: string }).id;
	return { id, headers: bearer(await stack.patientToken(PATIENT_BOOKING, id)) };
}

/** A patient who booked, arrived and was called by the Station's clinician: an in-progress Encounter. */
async function consultation() {
	const patient = await newPatient();
	const booked = await api('POST', '/appointments', patient.headers, {
		stationId: STATION,
		start: nextSlot(),
		reason: 'Chest pain since morning',
	});
	await api('POST', `/appointments/${booked.body!['id']}/waiting-room`, patient.headers);
	const called = await api('POST', `/stations/${STATION}/waiting-room/call-next`, bearer(clinician));
	expect(called.status).toBe(200);
	return { patient, encounterId: called.body!['encounterId'] as string };
}

const access = (encounterId: string, headers: Record<string, string>) =>
	api('GET', consultationAccessPath(encounterId), headers);

describe('consultation media access', () => {
	it('lets the patient of an in-progress Encounter upload and a clinician of its Station watch', async () => {
		const { patient, encounterId } = await consultation();
		expect(await access(encounterId, patient.headers)).toEqual({ status: 200, body: { encounterId, role: 'patient' } });
		expect(await access(encounterId, bearer(clinician))).toEqual({
			status: 200,
			body: { encounterId, role: 'clinician' },
		});
	});

	it('refuses everyone else with the same 404, so it does not say whether a consultation exists', async () => {
		const { encounterId } = await consultation();
		const stranger = await newPatient();
		const otherStation = await stack.token(CLINICIAN_SCHEDULING, { 'cognito:groups': ['station-icu-2'] });
		const refused: [string, Record<string, string>][] = [
			['another patient', stranger.headers],
			['a clinician of another Station', bearer(otherStation)],
		];
		for (const [who, headers] of refused) {
			const response = await access(encounterId, headers);
			expect({ who, status: response.status }).toEqual({ who, status: 404 });
		}
		const unknown = await access(NEVER, bearer(clinician));
		expect(unknown.status).toBe(404);
		expect(unknown.body).toMatchObject({ status: 404 });
	});

	it('refuses an Encounter that is finished, planned or cancelled, to its patient and its clinician alike', async () => {
		for (const status of ['finished', 'planned', 'cancelled', 'entered-in-error']) {
			const { patient, encounterId } = await consultation();
			await stack.pool.query('UPDATE clinical_encounters SET status = $2 WHERE id = $1', [encounterId, status]);
			expect({ status, patient: (await access(encounterId, patient.headers)).status }).toEqual({
				status,
				patient: 404,
			});
			expect({ status, clinician: (await access(encounterId, bearer(clinician))).status }).toEqual({
				status,
				clinician: 404,
			});
		}
	});

	it('answers 404 to an Encounter that no Appointment opened', async () => {
		const patient = await newPatient();
		const created = await api(
			'POST',
			'/fhir/Encounter',
			{ ...bearer(clinician), 'content-type': 'application/fhir+json' },
			{
				resourceType: 'Encounter',
				status: 'in-progress',
				class: { code: 'VR' },
				subject: { reference: `Patient/${patient.id}` },
			},
		);
		expect(created.status).toBe(201);
		expect((await access(created.body!['id'] as string, patient.headers)).status).toBe(404);
	});

	it.each([
		'',
		'not-a-uuid',
		'00000000-0000-0000-0000-000000000000',
		`${NEVER}%0a`,
		`${NEVER}x`,
		'%00',
		`${NEVER}/..`,
		'1'.repeat(300),
	])('answers 404 to the malformed Encounter id %j', async (id) => {
		const response = await fetch(`${stack.base}/consultations/${id}/media-access`, { headers: bearer(clinician) });
		expect(response.status).toBe(404);
	});

	it('fails closed on the token: no token, no scope, both roles, no linked Patient', async () => {
		const { encounterId } = await consultation();
		expect((await access(encounterId, {})).status).toBe(401);
		expect((await access(encounterId, bearer('not.a.jwt'))).status).toBe(401);
		expect((await access(encounterId, bearer(await stack.token('openid user/*.read')))).status).toBe(403);
		const both = await stack.token('openid patient/Appointment.* user/Appointment.*');
		expect((await access(encounterId, bearer(both))).status).toBe(403);
		// A patient scope whose `sub` the api never linked to a Patient is nobody.
		const unlinked = await stack.token(PATIENT_BOOKING);
		expect((await access(encounterId, bearer(unlinked))).status).toBe(403);
		const noStation = await stack.token(CLINICIAN_SCHEDULING, { 'cognito:groups': [] });
		expect((await access(encounterId, bearer(noStation))).status).toBe(403);
	});

	it('ignores a patient claim a forged token carries', async () => {
		const { patient, encounterId } = await consultation();
		const stranger = await newPatient();
		const forged = await stack.token(PATIENT_BOOKING, { patient: patient.id, sub: crypto.randomUUID() });
		expect((await access(encounterId, bearer(forged))).status).toBe(403);
		expect((await access(encounterId, stranger.headers)).status).toBe(404);
	});
});

describe("a Station's consultations", () => {
	it('lists the in-progress consultations of the Station to its clinicians, and drops one that finished', async () => {
		const { encounterId } = await consultation();
		const listed = await api('GET', stationConsultationsPath(STATION), bearer(clinician));
		expect(listed.status).toBe(200);
		expect(listed.body!['stationId']).toBe(STATION);
		expect((listed.body!['consultations'] as { encounterId: string }[]).map((row) => row.encounterId)).toContain(
			encounterId,
		);
		await stack.pool.query("UPDATE clinical_encounters SET status = 'finished' WHERE id = $1", [encounterId]);
		const after = await api('GET', stationConsultationsPath(STATION), bearer(clinician));
		expect((after.body!['consultations'] as { encounterId: string }[]).map((row) => row.encounterId)).not.toContain(
			encounterId,
		);
	});

	it('refuses a patient, a clinician of another Station and an unknown Station', async () => {
		const patient = await newPatient();
		const otherStation = await stack.token(CLINICIAN_SCHEDULING, { 'cognito:groups': ['station-icu-2'] });
		expect((await api('GET', stationConsultationsPath(STATION), patient.headers)).status).toBe(403);
		expect((await api('GET', stationConsultationsPath(STATION), bearer(otherStation))).status).toBe(403);
		expect((await api('GET', stationConsultationsPath('Not A Station'), bearer(clinician))).status).toBe(404);
		expect((await api('GET', stationConsultationsPath(STATION), {})).status).toBe(401);
	});
});
