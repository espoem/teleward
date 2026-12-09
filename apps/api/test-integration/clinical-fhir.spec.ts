import {
	type ClinicalStack,
	CLINICIAN,
	PATIENT,
	READ_ONLY_CLINICIAN,
	startClinicalStack,
	WRITE_ONLY,
} from './support/clinical-stack.js';

let stack: ClinicalStack;
let doctor: string;
let readOnly: string;

beforeAll(async () => {
	stack = await startClinicalStack();
	doctor = await stack.token(CLINICIAN);
	readOnly = await stack.token(READ_ONLY_CLINICIAN);
}, 90_000);

afterAll(async () => {
	await stack?.stop();
});

type Headers = Record<string, string>;
const fhirJson = 'application/fhir+json';

async function call(method: string, path: string, token: string | undefined, body?: unknown, headers: Headers = {}) {
	const response = await fetch(`${stack.base}${path}`, {
		method,
		headers: {
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...(body !== undefined ? { 'content-type': fhirJson } : {}),
			...headers,
		},
		...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
	});
	const text = await response.text();
	return { status: response.status, headers: response.headers, body: text ? (JSON.parse(text) as any) : undefined };
}

let counter = 0;
const patientBody = (name = `Patient ${Date.now()}-${counter++}`) => ({
	resourceType: 'Patient',
	name: [{ text: name }],
	birthDate: '1992-05-14',
});
async function createPatient(name?: string): Promise<{ id: string; etag: string }> {
	const created = await call('POST', '/fhir/Patient', doctor, patientBody(name));
	expect(created.status).toBe(201);
	return { id: created.body.id, etag: created.headers.get('etag')! };
}
const encounterBody = (patientId: string, overrides: object = {}) => ({
	resourceType: 'Encounter',
	status: 'finished',
	class: { code: 'AMB' },
	subject: { reference: `Patient/${patientId}` },
	...overrides,
});
const observationBody = (patientId: string, overrides: object = {}) => ({
	resourceType: 'Observation',
	status: 'final',
	code: { text: 'Heart rate' },
	subject: { reference: `Patient/${patientId}` },
	effectiveDateTime: '2026-01-01T10:05:00Z',
	valueString: '72',
	...overrides,
});

describe('content type (F3)', () => {
	it('accepts application/fhir+json and application/json bodies', async () => {
		const fhir = await call('POST', '/fhir/Patient', doctor, patientBody());
		expect(fhir.status).toBe(201);
		expect(fhir.headers.get('content-type')).toContain(fhirJson);
		const plain = await call('POST', '/fhir/Patient', doctor, patientBody(), { 'content-type': 'application/json' });
		expect(plain.status).toBe(201);
	});

	it('answers a body that is not JSON, and malformed JSON, with a 400 OperationOutcome', async () => {
		for (const body of ['{"resourceType":', 'null', '[]', '"text"', '42']) {
			const response = await call('POST', '/fhir/Patient', doctor, body);
			expect([body, response.status]).toEqual([body, 400]);
			expect(response.headers.get('content-type')).toContain(fhirJson);
			expect(response.body.resourceType).toBe('OperationOutcome');
		}
		const text = await call('POST', '/fhir/Patient', doctor, 'plain', { 'content-type': 'text/plain' });
		expect(text.status).toBe(400);
	});

	it('answers an If-Match over 1 KiB with a 400 OperationOutcome', async () => {
		const { id } = await createPatient();
		const response = await call('PUT', `/fhir/Patient/${id}`, doctor, patientBody(), {
			'if-match': Array.from({ length: 400 }, () => '"1"').join(','),
		});
		expect(response.status).toBe(400);
		expect(response.body.resourceType).toBe('OperationOutcome');
	});

	it('answers a body over the size limit with an OperationOutcome', async () => {
		const huge = patientBody('x'.repeat(200_000));
		const response = await call('POST', '/fhir/Patient', doctor, huge);
		expect(response.status).toBe(413);
		expect(response.body.resourceType).toBe('OperationOutcome');
	});
});

describe('write scopes (F2)', () => {
	it('denies a read-only token every write with a 403 OperationOutcome', async () => {
		const { id, etag } = await createPatient();
		for (const [method, path, body] of [
			['POST', '/fhir/Patient', patientBody()],
			['PUT', `/fhir/Patient/${id}`, patientBody()],
			['POST', '/fhir/Encounter', encounterBody(id)],
			['POST', '/fhir/Observation', observationBody(id)],
		] as const) {
			const response = await call(method, path, readOnly, body, { 'if-match': etag });
			expect([`${method} ${path}`, response.status]).toEqual([`${method} ${path}`, 403]);
			expect(response.body.issue[0].diagnostics).toContain('user/*.write');
		}
		// Nothing was changed.
		expect((await call('GET', `/fhir/Patient/${id}`, readOnly)).headers.get('etag')).toBe(etag);
	});

	it('lets a token with only user/*.write write but not read', async () => {
		const writer = await stack.token(WRITE_ONLY);
		expect((await call('POST', '/fhir/Patient', writer, patientBody())).status).toBe(201);
		expect((await call('GET', '/fhir/Patient', writer)).status).toBe(403);
	});

	it('denies a patient token every write', async () => {
		const { id } = await createPatient();
		const patient = await stack.patientToken(PATIENT, id);
		expect((await call('POST', '/fhir/Patient', patient, patientBody())).status).toBe(403);
		expect((await call('PUT', `/fhir/Patient/${id}`, patient, patientBody(), { 'if-match': '*' })).status).toBe(403);
	});
});

describe('patient compartment (F2)', () => {
	it('lets a patient token read its own Patient, Encounters and Observations, and nothing else', async () => {
		const mine = await createPatient('Mine');
		const other = await createPatient('Other');
		const myEncounter = await call('POST', '/fhir/Encounter', doctor, encounterBody(mine.id));
		const otherEncounter = await call('POST', '/fhir/Encounter', doctor, encounterBody(other.id));
		const myObservation = await call('POST', '/fhir/Observation', doctor, observationBody(mine.id));
		const otherObservation = await call('POST', '/fhir/Observation', doctor, observationBody(other.id));
		const token = await stack.patientToken(PATIENT, mine.id);

		expect((await call('GET', `/fhir/Patient/${mine.id}`, token)).status).toBe(200);
		expect((await call('GET', `/fhir/Encounter/${myEncounter.body.id}`, token)).status).toBe(200);
		expect((await call('GET', `/fhir/Observation/${myObservation.body.id}`, token)).status).toBe(200);

		// Records of another Patient look absent, so the response does not reveal that they exist.
		for (const path of [
			`/fhir/Patient/${other.id}`,
			`/fhir/Encounter/${otherEncounter.body.id}`,
			`/fhir/Observation/${otherObservation.body.id}`,
		]) {
			const response = await call('GET', path, token);
			expect([path, response.status]).toEqual([path, 404]);
			expect(response.body.resourceType).toBe('OperationOutcome');
		}

		const patients = await call('GET', '/fhir/Patient', token);
		expect(patients.body.entry.map((entry: { resource: { id: string } }) => entry.resource.id)).toEqual([mine.id]);
		expect(patients.body.total).toBe(1);
		// Asking for another patient's records through a search parameter returns nothing.
		const stolen = await call('GET', `/fhir/Encounter?patient=${other.id}`, token);
		expect(stolen.body.total).toBe(0);
		expect(stolen.body.entry).toBeUndefined();
		const own = await call('GET', '/fhir/Observation', token);
		expect(own.body.entry.map((entry: { resource: { id: string } }) => entry.resource.id)).toEqual([
			myObservation.body.id,
		]);
	});

	it('gives a patient token with no linked Patient a 403 on every read', async () => {
		const unlinked = await stack.token(PATIENT);
		for (const path of ['/fhir/Patient', '/fhir/Encounter', '/fhir/Observation']) {
			expect([path, (await call('GET', path, unlinked)).status]).toEqual([path, 403]);
		}
	});

	it('ignores a `patient` claim in the token: only the api link names the Patient', async () => {
		const mine = await createPatient();
		const other = await createPatient();
		const linked = await stack.patientToken(PATIENT, mine.id);
		const forgedSub = JSON.parse(Buffer.from(linked.split('.')[1]!, 'base64url').toString()).sub as string;
		const forged = await stack.token(PATIENT, { sub: forgedSub, patient: other.id });
		const response = await call('GET', `/fhir/Patient/${other.id}`, forged);
		expect(response.status).toBe(404);
		expect((await call('GET', `/fhir/Patient/${mine.id}`, forged)).status).toBe(200);
	});

	it('ignores a patient id the client sends outside the token', async () => {
		const mine = await createPatient();
		const other = await createPatient();
		const token = await stack.patientToken(PATIENT, mine.id);
		const response = await call('GET', `/fhir/Patient/${other.id}`, token, undefined, { 'x-patient': other.id });
		expect(response.status).toBe(404);
	});
});

describe('If-Match and optimistic concurrency (F4, F5)', () => {
	it('requires If-Match on an update (428) and names the reason', async () => {
		const { id } = await createPatient();
		const response = await call('PUT', `/fhir/Patient/${id}`, doctor, patientBody());
		expect(response.status).toBe(428);
		expect(response.body.resourceType).toBe('OperationOutcome');
	});

	it('accepts *, the current tag, and a list that holds it', async () => {
		const { id, etag } = await createPatient();
		const star = await call('PUT', `/fhir/Patient/${id}`, doctor, patientBody('Star'), { 'if-match': '*' });
		expect(star.status).toBe(200);
		expect(star.headers.get('etag')).toBe('"2"');
		const list = await call('PUT', `/fhir/Patient/${id}`, doctor, patientBody('List'), { 'if-match': '"99", "2"' });
		expect(list.status).toBe(200);
		expect(list.headers.get('etag')).toBe('"3"');
		expect(etag).toBe('"1"');
	});

	it('answers 412 for a stale tag, a weak tag and a list without the current tag', async () => {
		const { id } = await createPatient();
		for (const ifMatch of ['"2"', 'W/"1"', '"7", "8"', '"abc"']) {
			const response = await call('PUT', `/fhir/Patient/${id}`, doctor, patientBody(), { 'if-match': ifMatch });
			expect([ifMatch, response.status]).toEqual([ifMatch, 412]);
			expect(response.body.resourceType).toBe('OperationOutcome');
		}
		expect((await call('GET', `/fhir/Patient/${id}`, doctor)).headers.get('etag')).toBe('"1"');
	});

	it('answers 400 for an If-Match that is not * or entity-tags', async () => {
		const { id } = await createPatient();
		for (const ifMatch of ['1', '"1" "2"', '*, "1"', 'garbage']) {
			const response = await call('PUT', `/fhir/Patient/${id}`, doctor, patientBody(), { 'if-match': ifMatch });
			expect([ifMatch, response.status]).toEqual([ifMatch, 400]);
		}
	});

	it('answers 404 for an update of a Patient that does not exist, also with If-Match *', async () => {
		const missing = '019d0000-0000-7000-8000-00000000dead';
		expect((await call('PUT', `/fhir/Patient/${missing}`, doctor, patientBody(), { 'if-match': '*' })).status).toBe(
			404,
		);
		expect((await call('PUT', `/fhir/Patient/${missing}`, doctor, patientBody(), { 'if-match': '"1"' })).status).toBe(
			404,
		);
	});

	it('lets exactly one of 8 concurrent updates with the same ETag win', async () => {
		const { id } = await createPatient('Contended');
		const results = await Promise.all(
			Array.from({ length: 8 }, (_unused, index) =>
				call('PUT', `/fhir/Patient/${id}`, doctor, patientBody(`Writer ${index}`), { 'if-match': '"1"' }),
			),
		);
		const statuses = results.map((result) => result.status).toSorted();
		expect(statuses).toEqual([200, 412, 412, 412, 412, 412, 412, 412]);
		const winner = results.find((result) => result.status === 200)!;
		const stored = await call('GET', `/fhir/Patient/${id}`, doctor);
		expect(stored.headers.get('etag')).toBe('"2"');
		expect(stored.body.name[0].text).toBe(winner.body.name[0].text);
	});

	it('replaces the resource: an element the update omits is cleared, not kept', async () => {
		const { id } = await createPatient();
		const created = await call(
			'POST',
			'/fhir/Encounter',
			doctor,
			encounterBody(id, { reasonCode: [{ text: 'Cough' }] }),
		);
		expect(created.body.reasonCode[0].text).toBe('Cough');
		const updated = await call('PUT', `/fhir/Encounter/${created.body.id}`, doctor, encounterBody(id), {
			'if-match': '"1"',
		});
		expect(updated.status).toBe(200);
		expect(updated.body.reasonCode).toBeUndefined();
	});

	it('rejects a body whose id differs from the URL', async () => {
		const { id } = await createPatient();
		const other = await createPatient();
		const response = await call(
			'PUT',
			`/fhir/Patient/${id}`,
			doctor,
			{ ...patientBody(), id: other.id },
			{ 'if-match': '*' },
		);
		expect(response.status).toBe(400);
	});
});

describe('ids', () => {
	it('rejects an id in a create body: the server assigns it', async () => {
		const { id } = await createPatient();
		const withId = '019d0000-0000-7000-8000-00000000beef';
		for (const [path, body] of [
			['/fhir/Patient', { ...patientBody(), id: withId }],
			['/fhir/Encounter', encounterBody(id, { id: withId })],
			['/fhir/Observation', observationBody(id, { id: withId })],
		] as const) {
			const response = await call('POST', path, doctor, body);
			expect([path, response.status]).toEqual([path, 400]);
			expect(response.body.issue[0].expression).toEqual(['id']);
		}
		expect((await call('GET', `/fhir/Patient/${withId}`, doctor)).status).toBe(404);
	});
});

describe('references (F8)', () => {
	it('answers 400 for a missing subject, an unknown Patient and an unknown Encounter', async () => {
		const { id } = await createPatient();
		const unknown = '019d0000-0000-7000-8000-00000000dead';
		const cases: Array<[string, string, object]> = [
			['no subject', '/fhir/Encounter', { ...encounterBody(id), subject: undefined }],
			['unknown patient', '/fhir/Encounter', encounterBody(unknown)],
			['no subject', '/fhir/Observation', { ...observationBody(id), subject: undefined }],
			['unknown patient', '/fhir/Observation', observationBody(unknown)],
			[
				'unknown encounter',
				'/fhir/Observation',
				observationBody(id, { encounter: { reference: `Encounter/${unknown}` } }),
			],
		];
		for (const [name, path, body] of cases) {
			const response = await call('POST', path, doctor, body);
			expect([`${name} ${path}`, response.status]).toEqual([`${name} ${path}`, 400]);
			expect(response.body.resourceType).toBe('OperationOutcome');
		}
		// No orphan was stored.
		expect((await call('GET', `/fhir/Encounter?patient=${unknown}`, doctor)).body.total).toBe(0);
	});

	it('rejects an Observation whose Encounter belongs to another Patient', async () => {
		const first = await createPatient();
		const second = await createPatient();
		const encounter = await call('POST', '/fhir/Encounter', doctor, encounterBody(first.id));
		const response = await call(
			'POST',
			'/fhir/Observation',
			doctor,
			observationBody(second.id, { encounter: { reference: `Encounter/${encounter.body.id}` } }),
		);
		expect(response.status).toBe(400);
		expect(response.body.issue[0].expression).toEqual(['encounter']);
	});

	it('moving an update to an unknown Patient is a 400, not a 500', async () => {
		const { id } = await createPatient();
		const encounter = await call('POST', '/fhir/Encounter', doctor, encounterBody(id));
		const response = await call(
			'PUT',
			`/fhir/Encounter/${encounter.body.id}`,
			doctor,
			encounterBody('019d0000-0000-7000-8000-00000000dead'),
			{ 'if-match': '"1"' },
		);
		expect(response.status).toBe(400);
	});
});

// Checklist C against the whole stack: schema, PostgreSQL and error handler. Every body is a 400 OperationOutcome.
describe('hostile input never reaches a 500 (F9)', () => {
	const bad: Array<[string, string, (patientId: string) => object]> = [
		['whitespace-only name', '/fhir/Patient', () => patientBody('   ')],
		['name with trailing newline', '/fhir/Patient', () => patientBody('Alice\n')],
		['name with U+0001', '/fhir/Patient', () => patientBody('Al\u0001ice')],
		['name with U+0085', '/fhir/Patient', () => patientBody('Al\u0085ice')],
		['name with U+007F', '/fhir/Patient', () => patientBody('Al\u007fice')],
		['name with NUL', '/fhir/Patient', () => patientBody('Al\u0000ice')],
		['name of max length + 1', '/fhir/Patient', () => patientBody('a'.repeat(201))],
		['birthDate with trailing newline', '/fhir/Patient', () => ({ ...patientBody(), birthDate: '1990-01-01\n' })],
		['birthDate 0000-00-00', '/fhir/Patient', () => ({ ...patientBody(), birthDate: '0000-00-00' })],
		['birthDate year 0000', '/fhir/Patient', () => ({ ...patientBody(), birthDate: '0000-01-01' })],
		['birthDate 30 February', '/fhir/Patient', () => ({ ...patientBody(), birthDate: '1990-02-30' })],
		['unknown element', '/fhir/Patient', () => ({ ...patientBody(), gender: 'female' })],
		['unknown Encounter status', '/fhir/Encounter', (id) => encounterBody(id, { status: 'bogus-status' })],
		['unknown class code', '/fhir/Encounter', (id) => encounterBody(id, { class: { code: 'XYZ' } })],
		['period.start not a date', '/fhir/Encounter', (id) => encounterBody(id, { period: { start: 'not-a-date' } })],
		[
			'period.start without zone',
			'/fhir/Encounter',
			(id) => encounterBody(id, { period: { start: '2026-01-01T10:00:00' } }),
		],
		[
			'period out of order',
			'/fhir/Encounter',
			(id) => encounterBody(id, { period: { start: '2026-01-02T00:00:00Z', end: '2026-01-01T00:00:00Z' } }),
		],
		[
			'reason of max length + 1',
			'/fhir/Encounter',
			(id) => encounterBody(id, { reasonCode: [{ text: 'r'.repeat(501) }] }),
		],
		['reason with a newline', '/fhir/Encounter', (id) => encounterBody(id, { reasonCode: [{ text: 'a\nb' }] })],
		['Observation without code', '/fhir/Observation', (id) => observationBody(id, { code: undefined })],
		['Observation without value', '/fhir/Observation', (id) => observationBody(id, { valueString: undefined })],
		['Observation code U+0001', '/fhir/Observation', (id) => observationBody(id, { code: { text: 'a\u0001' } })],
		['Observation status planned', '/fhir/Observation', (id) => observationBody(id, { status: 'planned' })],
		[
			'Observation date year 0000',
			'/fhir/Observation',
			(id) => observationBody(id, { effectiveDateTime: '0000-01-01T00:00:00Z' }),
		],
		[
			'Observation value max length + 1',
			'/fhir/Observation',
			(id) => observationBody(id, { valueString: 'v'.repeat(501) }),
		],
		[
			'Observation quantity without unit',
			'/fhir/Observation',
			(id) => observationBody(id, { valueString: undefined, valueQuantity: { value: 1 } }),
		],
		[
			'Observation quantity of 1e999',
			'/fhir/Observation',
			(id) =>
				`{"resourceType":"Observation","status":"final","code":{"text":"x"},"subject":{"reference":"Patient/${id}"},"effectiveDateTime":"2026-01-01T10:05:00Z","valueQuantity":{"value":1e999,"unit":"u"}}` as unknown as object,
		],
	];

	it.each(bad)('rejects %s with 400 and an OperationOutcome', async (_name, path, build) => {
		const { id } = await createPatient();
		const response = await call('POST', path, doctor, build(id));
		expect(response.status).toBe(400);
		expect(response.headers.get('content-type')).toContain(fhirJson);
		expect(response.body.resourceType).toBe('OperationOutcome');
		// The OperationOutcome never echoes the hostile value or an error message.
		expect(JSON.stringify(response.body)).not.toMatch(/\\u0001|bogus|stack|ZodError|postgres/i);
	});

	it('stores nothing for any of them', async () => {
		const names = await call('GET', '/fhir/Patient?name=Alice', doctor);
		expect(names.body.total).toBe(0);
	});

	it('does not let a hostile id or search parameter reach the database', async () => {
		for (const id of [
			'not-a-uuid',
			'example-patient',
			"'; DROP TABLE clinical_patients; --",
			'00000000-0000-0000-0000-000000000000',
			'%00',
			'A'.repeat(5000),
		]) {
			const read = await call('GET', `/fhir/Patient/${encodeURIComponent(id)}`, doctor);
			expect([id, read.status]).toEqual([id, 404]);
			expect(read.body.resourceType).toBe('OperationOutcome');
			const write = await call('PUT', `/fhir/Patient/${encodeURIComponent(id)}`, doctor, patientBody(), {
				'if-match': '*',
			});
			expect([id, write.status]).toEqual([id, 404]);
		}
		for (const query of [
			'_count=0',
			'_count=101x',
			'_count=1e1',
			'patient=nope',
			'status=bogus',
			'_cursor=garbage',
			'_cursor=',
		]) {
			const response = await call('GET', `/fhir/Encounter?${query}`, doctor);
			expect([query, response.status]).toEqual([query, 400]);
			expect(response.body.resourceType).toBe('OperationOutcome');
		}
		expect((await call('GET', '/fhir/Patient?name=%01', doctor)).status).toBe(400);
	});
});

describe('search, Bundle and paging (F7, F10)', () => {
	it('omits entry for a search with no match, and gives a self link', async () => {
		const response = await call('GET', '/fhir/Patient?name=no-such-patient-anywhere', doctor);
		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({ resourceType: 'Bundle', type: 'searchset', total: 0 });
		expect(response.body.entry).toBeUndefined();
		expect(response.body.link).toEqual([
			{ relation: 'self', url: `${stack.base}/fhir/Patient?name=no-such-patient-anywhere` },
		]);
	});

	it('pages newest first with _count, next links and no repeats, and total counts every match', async () => {
		const tag = `Pager${Date.now()}`;
		const created: string[] = [];
		for (let index = 0; index < 5; index++) created.push((await createPatient(`${tag} ${index}`)).id);

		const seen: string[] = [];
		let url: string | undefined = `${stack.base}/fhir/Patient?name=${tag}&_count=2`;
		const sizes: number[] = [];
		while (url) {
			const response: any = await fetch(url, { headers: { authorization: `Bearer ${doctor}` } }).then((r) => r.json());
			expect(response.total).toBe(5);
			sizes.push(response.entry.length);
			seen.push(...response.entry.map((entry: { resource: { id: string } }) => entry.resource.id));
			url = response.link.find((link: { relation: string; url: string }) => link.relation === 'next')?.url;
		}
		expect(sizes).toEqual([2, 2, 1]);
		expect(seen).toEqual(created.toReversed());
		expect(new Set(seen).size).toBe(5);
	});

	it('caps _count at 100 and rejects a cursor this api did not issue', async () => {
		const response = await call('GET', '/fhir/Patient?_count=1000', doctor);
		expect(response.status).toBe(200);
		expect(response.body.entry.length).toBeLessThanOrEqual(100);
		const tampered = await call('GET', `/fhir/Patient?_cursor=${Buffer.from('k1:1').toString('base64url')}`, doctor);
		expect(tampered.status).toBe(400);
		expect(tampered.body.issue[0].expression).toEqual(['_cursor']);
	});

	it('filters in SQL: a name search treats % and _ literally', async () => {
		const tag = `Like${Date.now()}`;
		await createPatient(`${tag} 100%`);
		await createPatient(`${tag} a_b`);
		await createPatient(`${tag} axb`);
		const percent = await call('GET', `/fhir/Patient?name=${encodeURIComponent(`${tag} 100%`)}`, doctor);
		expect(percent.body.total).toBe(1);
		const underscore = await call('GET', `/fhir/Patient?name=${encodeURIComponent(`${tag} a_b`)}`, doctor);
		expect(underscore.body.total).toBe(1);
		const wildcard = await call('GET', `/fhir/Patient?name=${encodeURIComponent('%')}`, doctor);
		// Only names that contain a literal percent sign match.
		for (const entry of wildcard.body.entry) expect(entry.resource.name[0].text).toContain('%');
	});

	it('filters Encounters and Observations by patient, status and code', async () => {
		const first = await createPatient();
		const second = await createPatient();
		await call('POST', '/fhir/Encounter', doctor, encounterBody(first.id, { status: 'planned' }));
		await call('POST', '/fhir/Encounter', doctor, encounterBody(first.id, { status: 'finished' }));
		await call('POST', '/fhir/Encounter', doctor, encounterBody(second.id));
		await call('POST', '/fhir/Observation', doctor, observationBody(first.id, { code: { text: 'Temperature' } }));
		await call('POST', '/fhir/Observation', doctor, observationBody(first.id));
		expect((await call('GET', `/fhir/Encounter?patient=Patient/${first.id}`, doctor)).body.total).toBe(2);
		expect((await call('GET', `/fhir/Encounter?patient=${first.id}&status=planned`, doctor)).body.total).toBe(1);
		expect((await call('GET', `/fhir/Observation?patient=${first.id}&code=Temperature`, doctor)).body.total).toBe(1);
		expect((await call('GET', `/fhir/Observation?patient=${second.id}`, doctor)).body.total).toBe(0);
	});

	it('round-trips every resource: what was written is what is read, with a quantity as a quantity', async () => {
		const { id } = await createPatient();
		const encounter = await call(
			'POST',
			'/fhir/Encounter',
			doctor,
			encounterBody(id, {
				period: { start: '2026-01-01T10:00:00Z', end: '2026-01-01T10:30:00Z' },
				reasonCode: [{ text: 'Cough' }],
			}),
		);
		expect(encounter.body).toMatchObject({
			status: 'finished',
			class: { code: 'AMB' },
			period: { start: '2026-01-01T10:00:00.000Z' },
		});
		const quantity = await call(
			'POST',
			'/fhir/Observation',
			doctor,
			observationBody(id, {
				valueString: undefined,
				valueQuantity: { value: 36.6, unit: 'Cel' },
				encounter: { reference: `Encounter/${encounter.body.id}` },
			}),
		);
		expect(quantity.status).toBe(201);
		expect(quantity.body.valueQuantity).toEqual({ value: 36.6, unit: 'Cel' });
		expect(quantity.body.valueString).toBeUndefined();
		expect(quantity.headers.get('location')).toBe(`/fhir/Observation/${quantity.body.id}`);
		const text = await call('POST', '/fhir/Observation', doctor, observationBody(id));
		expect(text.body.valueString).toBe('72');
		expect(text.body.valueQuantity).toBeUndefined();
	});

	it('serves the CapabilityStatement with versioning and the search parameters', async () => {
		const response = await call('GET', '/fhir/metadata', readOnly);
		expect(response.status).toBe(200);
		expect(response.body.rest[0].resource.map((resource: { type: string }) => resource.type)).toEqual([
			'Patient',
			'Encounter',
			'Observation',
			'Appointment',
		]);
		expect(response.body.rest[0].resource[0].versioning).toBe('versioned');
	});
});
