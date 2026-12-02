import { DEFAULT_THRESHOLDS, evaluate, ThresholdsSchema, thresholdsFromEnv } from './thresholds.js';

const severityOf = (code: string, value: number, unit: string | null) => {
	const result = evaluate(DEFAULT_THRESHOLDS, code, value, unit);
	return result.outcome === 'classified' ? result.severity : result.outcome;
};

describe('evaluate', () => {
	// Critical bounds are inclusive (a reading on one escalates); warning bounds are exclusive (a reading on one is normal).
	it.each([
		['Heart rate', 72, '/min', 'normal'],
		['Heart rate', 50, '/min', 'normal'],
		['Heart rate', 49.9, '/min', 'warning'],
		['Heart rate', 110, '/min', 'normal'],
		['Heart rate', 111, '/min', 'warning'],
		['Heart rate', 41, '/min', 'warning'],
		['Heart rate', 40, '/min', 'critical'],
		['Heart rate', 39, '/min', 'critical'],
		['Heart rate', 129, '/min', 'warning'],
		['Heart rate', 130, '/min', 'critical'],
		['Heart rate', 131, '/min', 'critical'],
		['SpO2', 97, '%', 'normal'],
		['SpO2', 92, '%', 'normal'],
		['SpO2', 91, '%', 'warning'],
		['SpO2', 88, '%', 'critical'],
		['SpO2', 87, '%', 'critical'],
		['SpO2', 100, '%', 'normal'],
		[' heart RATE ', 39, 'bpm', 'critical'],
	] as const)('%s %d %s is %s', (code, reading, unit, severity) => {
		expect(severityOf(code, reading, unit)).toBe(severity);
	});

	it('has no opinion on a vital without a threshold', () => {
		expect(severityOf('Blood glucose', 1, 'mmol/L')).toBe('no-threshold');
	});

	// F4: a finite value of any magnitude is classified; nothing is skipped for being outside a digit window.
	it.each([
		[1e7, 'critical'],
		[1e21, 'critical'],
		[-1e7, 'critical'],
		[1e-7, 'critical'],
		[Number.MAX_VALUE, 'critical'],
		[Number.MIN_VALUE, 'critical'],
	] as const)('classifies the finite heart rate %d as %s', (value, severity) => {
		expect(severityOf('Heart rate', value, '/min')).toBe(severity);
	});

	// F3: units. 98.6 degF is a normal temperature, not a critical 98.6 degC.
	it.each([
		['Body temperature', 98.6, '[degF]', 'normal'],
		['Body temperature', 98.6, '°F', 'normal'],
		['Body temperature', 102.2, '°F', 'critical'],
		['Body temperature', 100.4, '°F', 'normal'],
		['Body temperature', 100.5, '°F', 'warning'],
		['Body temperature', 37, 'Cel', 'normal'],
		['Body temperature', 98.6, 'Cel', 'critical'],
		['Body temperature', 96, '°F', 'warning'],
		['Body temperature', 95, '°F', 'critical'],
		['Systolic blood pressure', 120, 'mm[Hg]', 'normal'],
		['Systolic blood pressure', 120, 'mmHg', 'normal'],
		['Systolic blood pressure', 16, 'kPa', 'normal'],
		['Systolic blood pressure', 12, 'kPa', 'normal'],
		['Systolic blood pressure', 11.5, 'kPa', 'warning'],
		['Systolic blood pressure', 9, 'kPa', 'critical'],
		['Systolic blood pressure', 23, 'kPa', 'warning'],
		['Systolic blood pressure', 24, 'kPa', 'critical'],
		['Systolic blood pressure', 10, 'mmHg', 'critical'],
	] as const)('%s %d %s is %s', (code, reading, unit, severity) => {
		expect(severityOf(code, reading, unit)).toBe(severity);
	});

	it.each([
		['a unit with no conversion', 'Body temperature', 310, 'K'],
		['a case variant', 'Heart rate', 150, 'BPM'],
		['a prototype key', 'Heart rate', 150, 'constructor'],
		['a prototype key', 'Heart rate', 150, '__proto__'],
		['a unit of another dimension', 'SpO2', 50, 'mm[Hg]'],
		['no unit', 'Heart rate', 150, null],
		['an empty unit', 'Heart rate', 150, ''],
		['a unit with a trailing newline', 'Heart rate', 150, '/min\n'],
	])('gives %s no severity, never a wrong one', (_name, code, value, unit) => {
		expect(evaluate(DEFAULT_THRESHOLDS, code, value, unit)).toEqual({ outcome: 'unknown-unit', unit });
	});

	it.each([[Number.NaN], [Number.POSITIVE_INFINITY], [Number.NEGATIVE_INFINITY]])('rejects %d', (value) => {
		expect(() => evaluate(DEFAULT_THRESHOLDS, 'Heart rate', value, '/min')).toThrow(RangeError);
	});
});

describe('DEFAULT_THRESHOLDS', () => {
	it('is frozen, so no caller can change what every Station shares', () => {
		expect(Object.isFrozen(DEFAULT_THRESHOLDS)).toBe(true);
		expect(DEFAULT_THRESHOLDS.every((threshold) => Object.isFrozen(threshold))).toBe(true);
		expect(() => {
			(DEFAULT_THRESHOLDS as unknown as { criticalHigh: number }[])[0]!.criticalHigh = 1;
		}).toThrow(TypeError);
	});
});

describe('ThresholdsSchema', () => {
	const valid = {
		code: 'Heart rate',
		unit: '/min',
		criticalLow: 40,
		warningLow: 50,
		warningHigh: 110,
		criticalHigh: 130,
	};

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
		['a code with a newline', { ...valid, code: 'Heart\nrate' }],
		['a code with a C0 control', { ...valid, code: 'Heart\x01rate' }],
		['a code with DEL', { ...valid, code: 'Heart\x7frate' }],
		['a code with a C1 control', { ...valid, code: 'Heart\x85rate' }],
		['no unit', { code: 'Heart rate', criticalLow: 40 }],
		['an unknown unit', { ...valid, unit: 'furlong' }],
		['a unit with a trailing newline', { ...valid, unit: '/min\n' }],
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
		const thresholds = thresholdsFromEnv({
			MONITORING_THRESHOLDS: '[{"code":"Pulse","unit":"/min","warningHigh":100}]',
		});
		expect(evaluate(thresholds, 'Pulse', 101, '/min')).toEqual({ outcome: 'classified', severity: 'warning' });
	});

	it.each([['not json'], ['[]'], ['{}'], ['[{"code":"Pulse"}]'], ['[{"code":"Pulse","warningHigh":100}]']])(
		'throws on %s',
		(raw) => {
			expect(() => thresholdsFromEnv({ MONITORING_THRESHOLDS: raw })).toThrow(/./);
		},
	);
});

describe('Threshold code regex timing', () => {
	it('rejects 50k characters of control input in under 200 ms', () => {
		const template = { unit: '/min', warningLow: 50, warningHigh: 120, criticalLow: 40, criticalHigh: 130 };
		for (const code of [`${'a'.repeat(50_000)}\n`, '\u0001'.repeat(50_000), `${'é'.repeat(49_999)}\u0085`]) {
			const started = performance.now();
			expect(ThresholdsSchema.safeParse([{ ...template, code }]).success).toBe(false);
			expect(performance.now() - started).toBeLessThan(200);
		}
	});
});
