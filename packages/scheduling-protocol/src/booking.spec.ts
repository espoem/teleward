import * as z from 'zod/mini';
import {
	BookAppointmentRequest,
	bookAppointmentRequest,
	fieldErrors,
	REASON_MAX,
	REASON_PATTERN_SOURCE,
	Reason,
	SlotStart,
} from './booking.js';

const valid = { stationId: 'icu-1', start: '2026-12-03T09:30:00.000Z', reason: 'Follow-up after surgery' };

describe('the booking request', () => {
	it('accepts a station, a Slot start and a reason', () => {
		expect(z.safeParse(BookAppointmentRequest, valid).success).toBe(true);
	});

	it('refuses a body that names a patient: the Patient comes from the token', () => {
		for (const field of ['patientId', 'patient', 'subject', 'status']) {
			const parsed = z.safeParse(BookAppointmentRequest, { ...valid, [field]: crypto.randomUUID() });
			expect(parsed.success).toBe(false);
		}
	});

	it.each([null, undefined, 'text', 1, [], true])('refuses %s as a body', (body) => {
		expect(z.safeParse(BookAppointmentRequest, body).success).toBe(false);
	});

	it('reports each failing field once, by path and code, and never echoes a value', () => {
		const parsed = z.safeParse(BookAppointmentRequest, { stationId: 'ICU 1', start: 'tomorrow', reason: 'ab' });
		expect(parsed.success).toBe(false);
		if (parsed.success) return;
		const errors = fieldErrors(parsed.error);
		expect(errors).toEqual([
			{ field: 'stationId', code: 'invalid' },
			{ field: 'start', code: 'invalid' },
			{ field: 'reason', code: 'too-short' },
		]);
		expect(JSON.stringify(errors)).not.toContain('tomorrow');
	});
});

const ok = (value: unknown) => z.safeParse(Reason, value).success;
const code = (value: unknown, schema: z.ZodMiniType = Reason) => {
	const parsed = z.safeParse(schema, value);
	return parsed.success ? undefined : fieldErrors(parsed.error)[0]?.code;
};

describe('the reason', () => {
	it.each([
		['the shortest', 'abc'],
		['the longest', 'x'.repeat(REASON_MAX)],
		['Czech text', 'Bolest hlavy a závratě od pondělí'],
		['inner spaces and punctuation', 'Chest pain, 2 days; worse at night.'],
		['an emoji', 'Fever 🤒 since Monday'],
		['500 emoji (500 code points, 1000 UTF-16 units)', '🤒'.repeat(REASON_MAX)],
		['a zero-width space inside', 'ab​c'],
	])('accepts %s', (_name, value) => {
		expect(ok(value)).toBe(true);
	});

	it.each([
		['empty', '', 'required'],
		['one character', 'a', 'too-short'],
		['two characters', 'ab', 'too-short'],
		['two emoji', '🤒🤒', 'too-short'],
		['501 characters', 'x'.repeat(REASON_MAX + 1), 'too-long'],
		['501 emoji', '🤒'.repeat(REASON_MAX + 1), 'too-long'],
		['spaces only', '     ', 'invalid'],
		['no-break spaces only', '   ', 'invalid'],
		['ideographic spaces only', '　　　', 'invalid'],
		['a leading space', ' abc', 'invalid'],
		['a trailing space', 'abc ', 'invalid'],
		['a leading no-break space', ' abc', 'invalid'],
		['a trailing ideographic space', 'abc　', 'invalid'],
		['a trailing newline', 'abc\n', 'invalid'],
		['a newline inside', 'ab\nc', 'invalid'],
		['a tab inside', 'ab\tc', 'invalid'],
		['NUL', 'ab\u0000c', 'invalid'],
		['C0 control', 'ab\u0001c', 'invalid'],
		['DEL', 'ab\u007fc', 'invalid'],
		['C1 control NEL', 'ab\u0085c', 'invalid'],
		['C1 control 0x9f', 'ab\u009fc', 'invalid'],
		['not a string', 42, 'invalid'],
	])('refuses %s', (_name, value, expected) => {
		expect(ok(value)).toBe(false);
		expect(code(value)).toBe(expected);
	});

	it('is checked in linear time: 50 000 repeated characters finish in under 200 ms', () => {
		for (const hostile of [
			'a'.repeat(50_000),
			`${'a '.repeat(25_000)}\n`,
			' '.repeat(50_000),
			`${' '.repeat(50_000)}a`,
		]) {
			const started = performance.now();
			new RegExp(REASON_PATTERN_SOURCE).test(hostile);
			z.safeParse(Reason, hostile);
			expect(performance.now() - started).toBeLessThan(200);
		}
	});
});

describe('the Slot start', () => {
	it.each([
		['2026-12-03T09:00:00.000Z', true],
		['2026-12-03T09:30:00Z', true],
		['2026-12-03T09:15:00.000Z', false],
		['2026-12-03T09:00:01.000Z', false],
		['2026-12-03T09:00:00.500Z', false],
		['2026-12-03T10:30:00+01:00', false],
		['2026-12-03T09:00', false],
		['2026-12-03', false],
		['2026-02-30T09:00:00.000Z', false],
		['2026-12-03T24:00:00.000Z', false],
		['2026-12-03T09:00:00.000Z\n', false],
		['', false],
	])('%s is a Slot start: %s', (value, expected) => {
		expect(z.safeParse(SlotStart, value).success).toBe(expected);
	});

	it('names an off-grid time "not-a-slot" and a malformed one "invalid"', () => {
		expect(code('2026-12-03T09:15:00.000Z', SlotStart)).toBe('not-a-slot');
		expect(code('soon', SlotStart)).toBe('invalid');
	});
});

describe('the booking window', () => {
	const now = new Date('2026-12-03T09:10:00.000Z');
	const schema = bookAppointmentRequest(() => now);
	const codeOf = (start: string) => {
		const parsed = z.safeParse(schema, { ...valid, start });
		return parsed.success ? undefined : fieldErrors(parsed.error);
	};

	it('accepts the next Slot', () => {
		expect(codeOf('2026-12-03T09:30:00.000Z')).toBeUndefined();
	});

	it('refuses a Slot that already started, and one beyond 90 days', () => {
		expect(codeOf('2026-12-03T09:00:00.000Z')).toEqual([{ field: 'start', code: 'in-the-past' }]);
		expect(codeOf('2026-03-05T09:00:00.000Z')).toEqual([{ field: 'start', code: 'in-the-past' }]);
		expect(codeOf('2027-03-04T09:30:00.000Z')).toEqual([{ field: 'start', code: 'too-far-ahead' }]);
	});

	it('reads the clock each time it is asked, not once', () => {
		let current = new Date('2026-12-03T08:00:00.000Z');
		const live = bookAppointmentRequest(() => current);
		expect(z.safeParse(live, valid).success).toBe(true);
		current = new Date('2026-12-03T10:00:00.000Z');
		expect(z.safeParse(live, valid).success).toBe(false);
	});
});
