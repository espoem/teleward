import { describe, expect, it } from 'vitest';
import { EXPIRES_AT_PATTERN, expiresAt, MAX_TTL_HOURS } from '../lib/ttl.ts';

describe('expiresAt', () => {
	const now = new Date('2026-12-04T10:15:30.123Z');

	it.each([
		['1', '2026-12-04T11:15:30Z'],
		['4', '2026-12-04T14:15:30Z'],
	])('adds %s hours in UTC with seconds precision', (hours, expected) => {
		expect(expiresAt(now, hours)).toBe(expected);
		expect(expected).toMatch(EXPIRES_AT_PATTERN);
	});

	it('rolls over midnight', () => {
		expect(expiresAt(new Date('2026-12-31T22:00:00Z'), '4')).toBe('2027-01-01T02:00:00Z');
	});

	it(`caps the lifetime at ${MAX_TTL_HOURS} hours`, () => {
		expect(MAX_TTL_HOURS).toBe(4);
	});

	it.each([
		['zero', '0'],
		['five', '5'],
		['a leading zero', '01'],
		['a sign', '+1'],
		['a negative number', '-1'],
		['a fraction', '1.5'],
		['an exponent', '1e0'],
		['hex', '0x2'],
		['NaN', 'NaN'],
		['Infinity', 'Infinity'],
		['empty', ''],
		['whitespace only', ' '],
		['a trailing newline', '2\n'],
		['a leading space', ' 2'],
		['a control character', '2\u0001'],
		['a C1 control character', '2\u0085'],
		['two digits over the cap', '12'],
		['an enormous number', '9'.repeat(400)],
	])('rejects %s', (_name, value) => {
		expect(() => expiresAt(now, value)).toThrow(/./);
	});
});
