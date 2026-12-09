import { DEFAULT_THRESHOLDS, defineThresholds, evaluate, hasUniqueCodes, thresholdViolation } from './thresholds.js';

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

describe('thresholdViolation', () => {
	const valid = {
		code: 'Heart rate',
		unit: '/min',
		criticalLow: 40,
		warningLow: 50,
		warningHigh: 110,
		criticalHigh: 130,
	} as const;

	it('accepts nested bounds, and a one-sided Threshold', () => {
		expect(thresholdViolation(valid)).toBeUndefined();
		expect(thresholdViolation({ code: 'SpO2', unit: '%', criticalLow: 88, warningLow: 92 })).toBeUndefined();
	});

	it.each([
		['no bounds', { code: 'x', unit: '/min' }],
		['bounds out of order', { ...valid, warningLow: 30 }],
		['equal bounds', { ...valid, warningLow: 40 }],
	] as const)('refuses %s', (_name, threshold) => {
		expect(thresholdViolation(threshold)).toMatch(/strictly increase/);
	});
});

describe('defineThresholds', () => {
	const pulse = { code: 'Pulse', unit: '/min', warningHigh: 100 } as const;

	it('freezes what it is given and does not follow later changes to the caller\u2019s objects', () => {
		const input: { code: string; unit: '/min'; warningHigh: number } = { ...pulse };
		const thresholds = defineThresholds([input]);
		input.warningHigh = 1;
		expect(thresholds[0]!.warningHigh).toBe(100);
		expect(Object.isFrozen(thresholds)).toBe(true);
		expect(Object.isFrozen(thresholds[0])).toBe(true);
	});

	it('refuses a breached bound and a repeated code', () => {
		expect(() => defineThresholds([{ code: 'x', unit: '/min' }])).toThrow(RangeError);
		expect(() => defineThresholds([pulse, { ...pulse, code: ' PULSE' }])).toThrow(/once/);
		expect(hasUniqueCodes([pulse, { ...pulse, code: 'Other' }])).toBe(true);
	});
});
