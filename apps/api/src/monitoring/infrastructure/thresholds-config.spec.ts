import { DEFAULT_THRESHOLDS, evaluate } from '@teleward/domain';
import { ThresholdsSchema, thresholdsFromEnv } from './thresholds-config.js';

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
