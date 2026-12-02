import * as z from 'zod/mini';
import { AppointmentBody, AppointmentSearch, boundsOf, parseDateParam } from './fhir-appointment-schemas.js';

const iso = (date: Date | undefined) => date?.toISOString();

describe('the date search parameter', () => {
	it.each([
		['2026-12-03', '2026-12-03T00:00:00.000Z', '2026-12-04T00:00:00.000Z'],
		['eq2026-12-03', '2026-12-03T00:00:00.000Z', '2026-12-04T00:00:00.000Z'],
		['2026-12-03T09:30Z', '2026-12-03T09:30:00.000Z', '2026-12-03T09:31:00.000Z'],
		['2026-12-03T09:30:15Z', '2026-12-03T09:30:15.000Z', '2026-12-03T09:30:16.000Z'],
		['2026-12-03T11:30:00+02:00', '2026-12-03T09:30:00.000Z', '2026-12-03T09:30:01.000Z'],
	])('%s covers the range its precision names', (value, from, before) => {
		const bounds = parseDateParam(value)!;
		expect([iso(bounds.from), iso(bounds.before)]).toEqual([from, before]);
	});

	it.each([
		['ge2026-12-03', '2026-12-03T00:00:00.000Z', undefined],
		['gt2026-12-03', '2026-12-04T00:00:00.000Z', undefined],
		['lt2026-12-03', undefined, '2026-12-03T00:00:00.000Z'],
		['le2026-12-03', undefined, '2026-12-04T00:00:00.000Z'],
	])('%s bounds one side', (value, from, before) => {
		const bounds = parseDateParam(value)!;
		expect([iso(bounds.from), iso(bounds.before)]).toEqual([from, before]);
	});

	it.each([
		'',
		'tomorrow',
		'2026-02-30',
		'2026-13-01',
		'2026-12-03T25:00:00Z',
		'2026-12-03T09:30',
		'ne2026-12-03',
		'ge ge2026-12-03',
		`${'ge'.repeat(2000)}2026-12-03`,
	])('refuses %j', (value) => {
		expect(parseDateParam(value)).toBeUndefined();
	});

	it('ANDs two bounds and refuses a third value', () => {
		const bounds = boundsOf(['ge2026-12-03T09:00Z', 'lt2026-12-03T10:00Z'])!;
		expect([iso(bounds.from), iso(bounds.before)]).toEqual(['2026-12-03T09:00:00.000Z', '2026-12-03T10:00:00.000Z']);
		expect(boundsOf(['2026-12-01', 'x'])).toBeUndefined();
		expect(z.safeParse(AppointmentSearch, { date: ['2026-12-01', '2026-12-02', '2026-12-03'] }).success).toBe(false);
	});

	it('refuses a status outside the value set and a patient that is no reference', () => {
		expect(z.safeParse(AppointmentSearch, { status: 'booked,arrived' }).success).toBe(true);
		expect(z.safeParse(AppointmentSearch, { status: 'booked,nope' }).success).toBe(false);
		expect(z.safeParse(AppointmentSearch, { patient: "x' OR 1=1" }).success).toBe(false);
	});
});

const body = (extra: Record<string, unknown>) => ({
	resourceType: 'Appointment',
	status: 'booked',
	start: '2026-12-03T09:30:00.000Z',
	reasonCode: [{ text: 'Chest pain' }],
	participant: [
		{ actor: { reference: 'Patient/0197a5e0-0000-7000-8000-000000000001' }, status: 'accepted' },
		{
			actor: { type: 'Location', identifier: { system: 'urn:teleward:station', value: 'icu-1' } },
			status: 'accepted',
		},
	],
	...extra,
});
const accepted = (extra: Record<string, unknown>) => z.safeParse(AppointmentBody, body(extra)).success;

describe('the Appointment body numbers', () => {
	it.each([
		[1, true],
		[5, true],
		[0, false],
		[6, false],
		[3.5, false],
		[-1, false],
		['3', false],
		[null, false],
		[Number.NaN, false],
		[Number.POSITIVE_INFINITY, false],
	])('priority %j is accepted: %s', (priority, valid) => {
		expect(accepted({ priority })).toBe(valid);
	});

	it.each([
		[30, true],
		[29, false],
		[31, false],
		[0, false],
		[-30, false],
		[30.5, false],
		['30', false],
		[null, false],
	])('minutesDuration %j is accepted: %s', (minutesDuration, valid) => {
		expect(accepted({ minutesDuration })).toBe(valid);
	});
});

describe('the date scanner on hostile input', () => {
	const hostile = [
		'ge'.repeat(25_000),
		`ge${'0'.repeat(49_998)}`,
		`2026-12-03T${'0'.repeat(49_989)}`,
		`${'2026-12-03T09:30:00'.repeat(2_632)}Z`,
		`${'-'.repeat(49_999)}x`,
	];

	it.each(hostile.map((value) => [value.slice(0, 12), value] as const))(
		'50,000 characters starting %j take under 200 ms and are refused',
		(_label, value) => {
			expect(value.length).toBeGreaterThanOrEqual(49_999);
			const started = performance.now();
			expect(parseDateParam(value)).toBeUndefined();
			expect(z.safeParse(AppointmentSearch, { date: value }).success).toBe(false);
			expect(boundsOf([value])).toBeUndefined();
			expect(performance.now() - started).toBeLessThan(200);
		},
	);
});
