import { classify, DEFAULT_THRESHOLDS, readingOf, ThresholdsSchema, thresholdsFromEnv } from './thresholds.js';

describe('classify', () => {
	it.each([
		['Heart rate', 72, 'normal'],
		['Heart rate', 50, 'normal'],
		['Heart rate', 49.9, 'warning'],
		['Heart rate', 111, 'warning'],
		['Heart rate', 40, 'warning'],
		['Heart rate', 39, 'critical'],
		['Heart rate', 131, 'critical'],
		['SpO2', 97, 'normal'],
		['SpO2', 91, 'warning'],
		['SpO2', 87, 'critical'],
		['SpO2', 100, 'normal'],
		[' heart RATE ', 39, 'critical'],
	] as const)('%s %d is %s', (code, reading, severity) => {
		expect(classify(DEFAULT_THRESHOLDS, code, reading)).toBe(severity);
	});

	it('has no opinion on a vital without a threshold', () => {
		expect(classify(DEFAULT_THRESHOLDS, 'Blood glucose', 1)).toBeUndefined();
	});
});

describe('readingOf', () => {
	it.each([
		['72', 72],
		['-3.5', -3.5],
		['0', 0],
		['36.6', 36.6],
	])('reads %s', (text, number) => expect(readingOf(text)).toBe(number));

	// Number() would turn each of these into a number: ' ' is 0 (a false critical-low), '0x1F' is 31, '1e3' is 1000.
	it.each([
		[''],
		[' '],
		['   '],
		['72\n'],
		['\n72'],
		['0x1F'],
		['1e3'],
		['Infinity'],
		['NaN'],
		['+5'],
		['5.'],
		['.5'],
		['72 bpm'],
		['\x0172'],
		['\x8572'],
		['\x7f72'],
		['12345678'],
		['1.23456'],
		['--1'],
	])('refuses %j', (text) => expect(readingOf(text)).toBeUndefined());
});

describe('ThresholdsSchema', () => {
	const valid = { code: 'Heart rate', criticalLow: 40, warningLow: 50, warningHigh: 110, criticalHigh: 130 };

	it('accepts the defaults', () => expect(ThresholdsSchema.safeParse(DEFAULT_THRESHOLDS).success).toBe(true));

	it.each([
		['no bounds', { code: 'x' }],
		['bounds out of order', { ...valid, warningLow: 30 }],
		['equal bounds', { ...valid, warningLow: 40 }],
		['an unknown key', { ...valid, extra: 1 }],
		['a non-finite bound', { ...valid, criticalHigh: Number.POSITIVE_INFINITY }],
		['a huge bound', { ...valid, criticalHigh: 1e9 }],
		['an empty code', { ...valid, code: '' }],
		['a whitespace-only code', { ...valid, code: '   ' }],
		['an over-long code', { ...valid, code: 'a'.repeat(201) }],
	])('rejects %s', (_name, threshold) => {
		expect(ThresholdsSchema.safeParse([threshold]).success).toBe(false);
	});

	it('rejects an empty list and a repeated code', () => {
		expect(ThresholdsSchema.safeParse([]).success).toBe(false);
		expect(ThresholdsSchema.safeParse([valid, { ...valid, code: ' heart RATE' }]).success).toBe(false);
	});
});

describe('thresholdsFromEnv', () => {
	it('uses the defaults when unset', () => expect(thresholdsFromEnv({})).toBe(DEFAULT_THRESHOLDS));

	it('reads a JSON override', () => {
		const thresholds = thresholdsFromEnv({ MONITORING_THRESHOLDS: '[{"code":"Pulse","warningHigh":100}]' });
		expect(classify(thresholds, 'Pulse', 101)).toBe('warning');
	});

	it.each([['not json'], ['[]'], ['{}'], ['[{"code":"Pulse"}]']])('throws on %s', (raw) => {
		expect(() => thresholdsFromEnv({ MONITORING_THRESHOLDS: raw })).toThrow(/./);
	});
});
