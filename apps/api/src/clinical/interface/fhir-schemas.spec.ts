import { EncounterBody, EncounterSearch, ObservationBody, PatientBody, PatientSearch } from './fhir-schemas.js';

const patientId = '019d0000-0000-7000-8000-000000000001';
const subject = { reference: `Patient/${patientId}` };

const patient = (overrides: Record<string, unknown> = {}) => ({
	resourceType: 'Patient',
	name: [{ text: 'Alice Springs' }],
	birthDate: '1992-05-14',
	...overrides,
});
const encounter = (overrides: Record<string, unknown> = {}) => ({
	resourceType: 'Encounter',
	status: 'finished',
	class: { code: 'AMB' },
	subject,
	...overrides,
});
const observation = (overrides: Record<string, unknown> = {}) => ({
	resourceType: 'Observation',
	status: 'final',
	code: { text: 'Heart rate' },
	subject,
	effectiveDateTime: '2026-01-01T10:05:00Z',
	valueString: '72',
	...overrides,
});

describe('FHIR request schemas accept the documented subset', () => {
	it('accepts a minimal Patient, Encounter and Observation', () => {
		expect(PatientBody.safeParse(patient()).success).toBe(true);
		expect(EncounterBody.safeParse(encounter()).success).toBe(true);
		expect(ObservationBody.safeParse(observation()).success).toBe(true);
	});

	it('accepts the id and meta a client read back, and a quantity with a unit', () => {
		expect(PatientBody.safeParse(patient({ id: patientId, meta: { versionId: '3', lastUpdated: 'x' } })).success).toBe(
			true,
		);
		expect(
			ObservationBody.safeParse(observation({ valueString: undefined, valueQuantity: { value: 36.6, unit: 'Cel' } }))
				.success,
		).toBe(true);
	});
});

// The hostile-input tables of checklist C. Every row must be a validation failure (a 400), never a pass and never a throw.
describe('hostile text in a Patient name', () => {
	it.each([
		['trailing newline', 'Alice\n'],
		['leading space', ' Alice'],
		['trailing space', 'Alice '],
		['control character U+0001', 'Al\u0001ice'],
		['NEL U+0085', 'Al\u0085ice'],
		['DEL U+007F', 'Al\u007fice'],
		['NUL', 'Al\u0000ice'],
		['tab', 'Al\tice'],
		['whitespace only', '   '],
		['empty', ''],
		['max length + 1', 'a'.repeat(201)],
	])('rejects %s', (_name, value) => {
		expect(PatientBody.safeParse(patient({ name: [{ text: value }] })).success).toBe(false);
	});

	it('accepts exactly the maximum length', () => {
		expect(PatientBody.safeParse(patient({ name: [{ text: 'a'.repeat(200) }] })).success).toBe(true);
	});
});

describe('hostile dates', () => {
	it.each([
		['trailing newline', '1990-01-01\n'],
		['all zero', '0000-00-00'],
		['year zero', '0000-01-01'],
		['month 13', '1990-13-01'],
		['day 32', '1990-01-32'],
		['30 February', '1990-02-30'],
		['29 February in a common year', '1991-02-29'],
		['two-digit year', '90-01-01'],
		['year only (partial dates are not stored)', '1990'],
		['with a time', '1990-01-01T00:00:00Z'],
		['leading space', ' 1990-01-01'],
		['unicode digits', '１９９０-01-01'],
		['not a date', 'not-a-date'],
	])('rejects the birthDate %s', (_name, value) => {
		expect(PatientBody.safeParse(patient({ birthDate: value })).success).toBe(false);
	});

	it('accepts a leap day', () => {
		expect(PatientBody.safeParse(patient({ birthDate: '2000-02-29' })).success).toBe(true);
	});

	it.each([
		['trailing newline', '2026-01-01T10:05:00Z\n'],
		['no zone', '2026-01-01T10:05:00'],
		['date only', '2026-01-01'],
		['year zero', '0000-01-01T00:00:00Z'],
		['hour 24', '2026-01-01T24:00:00Z'],
		['month 00', '2026-00-01T10:05:00Z'],
		['not a date', 'yesterday'],
	])('rejects the effectiveDateTime %s', (_name, value) => {
		expect(ObservationBody.safeParse(observation({ effectiveDateTime: value })).success).toBe(false);
	});

	it('rejects an Encounter that ends before it starts', () => {
		const period = { start: '2026-01-01T10:30:00Z', end: '2026-01-01T10:00:00Z' };
		expect(EncounterBody.safeParse(encounter({ period })).success).toBe(false);
	});
});

describe('value sets', () => {
	it.each([
		['an unknown Encounter status', EncounterBody, encounter({ status: 'bogus-status' })],
		['an Encounter status in another case', EncounterBody, encounter({ status: 'Finished' })],
		['an unknown class code', EncounterBody, encounter({ class: { code: 'XYZ' } })],
		['an Encounter without class', EncounterBody, encounter({ class: undefined })],
		['an Observation status of another resource', ObservationBody, observation({ status: 'planned' })],
		['an Observation without status', ObservationBody, observation({ status: undefined })],
	])('rejects %s', (_name, schema, body) => {
		expect(schema.safeParse(body).success).toBe(false);
	});
});

describe('required references and elements', () => {
	it.each([
		['an Encounter without subject', EncounterBody, encounter({ subject: undefined })],
		['an Observation without subject', ObservationBody, observation({ subject: undefined })],
		['an Observation without code', ObservationBody, observation({ code: undefined })],
		['an Observation with a blank code', ObservationBody, observation({ code: { text: ' ' } })],
		['an Observation with no value', ObservationBody, observation({ valueString: undefined })],
		['an Observation with both values', ObservationBody, observation({ valueQuantity: { value: 1, unit: 'x' } })],
		[
			'a quantity without a unit',
			ObservationBody,
			observation({ valueString: undefined, valueQuantity: { value: 1 } }),
		],
		[
			'a quantity of NaN',
			ObservationBody,
			observation({ valueString: undefined, valueQuantity: { value: Number.NaN, unit: 'x' } }),
		],
		[
			'a quantity of Infinity',
			ObservationBody,
			observation({ valueString: undefined, valueQuantity: { value: Infinity, unit: 'x' } }),
		],
		['a Patient without a name', PatientBody, patient({ name: undefined })],
		['a Patient without a birthDate', PatientBody, patient({ birthDate: undefined })],
		['an empty Patient name list', PatientBody, patient({ name: [] })],
		['a Patient of another resourceType', PatientBody, patient({ resourceType: 'Person' })],
	])('rejects %s', (_name, schema, body) => {
		expect(schema.safeParse(body).success).toBe(false);
	});

	it.each([
		['an absolute URL', `https://evil.example/Patient/${patientId}`],
		['a bare id', patientId],
		['an id that is not a uuid', 'Patient/example-patient'],
		['the wrong type', `Encounter/${patientId}`],
		['a trailing newline', `Patient/${patientId}\n`],
		['a path traversal', `Patient/${patientId}/../x`],
		['an SQL fragment', "Patient/' OR 1=1 --"],
		['a fragment', `Patient/${patientId}#x`],
	])('rejects a subject reference with %s', (_name, reference) => {
		expect(EncounterBody.safeParse(encounter({ subject: { reference } })).success).toBe(false);
	});

	it('rejects an element the api does not store instead of dropping it', () => {
		expect(PatientBody.safeParse(patient({ gender: 'female' })).success).toBe(false);
		expect(PatientBody.safeParse(patient({ name: [{ text: 'A', family: 'B' }] })).success).toBe(false);
	});

	it('rejects an id that is not a uuid', () => {
		expect(PatientBody.safeParse(patient({ id: 'example-patient' })).success).toBe(false);
	});
});

describe('search parameters', () => {
	it.each([
		['a zero _count', { _count: '0' }],
		['a leading-zero _count', { _count: '05' }],
		['a hex _count', { _count: '0x10' }],
		['an exponent _count', { _count: '1e1' }],
		['a negative _count', { _count: '-1' }],
		['a repeated name', { name: ['a', 'b'] }],
		['a name with a control character', { name: 'a\u0001' }],
	])('rejects %s', (_name, query) => {
		expect(PatientSearch.safeParse(query).success).toBe(false);
	});

	it('rejects an unknown Encounter status and a patient that is not a uuid', () => {
		expect(EncounterSearch.safeParse({ status: 'bogus' }).success).toBe(false);
		expect(EncounterSearch.safeParse({ patient: 'Patient/1' }).success).toBe(false);
		expect(EncounterSearch.safeParse({ patient: `Patient/${patientId}`, status: 'finished' }).success).toBe(true);
	});

	it('checks 50,000 hostile characters in linear time', () => {
		const started = performance.now();
		for (const value of [' '.repeat(50_000), 'a'.repeat(50_000), '\n'.repeat(50_000)]) {
			PatientBody.safeParse(patient({ name: [{ text: value }], birthDate: value }));
			PatientSearch.safeParse({ name: value, _count: value });
			EncounterBody.safeParse(encounter({ subject: { reference: value } }));
		}
		expect(performance.now() - started).toBeLessThan(200);
	});
});
