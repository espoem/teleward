import { describe, expect, it } from 'vitest';
import { evaluateThreshold, parseObservationValue, parseThresholds } from './thresholds.js';

describe('thresholds', () => {
	it('validates a typed config with zod/mini', () => {
		const config = parseThresholds([{ vital: 'heartRate', warningHigh: 110, criticalHigh: 130 }]);
		expect(config).toHaveLength(1);
	});

	it('rejects an empty config', () => {
		expect(() => parseThresholds([])).toThrow(/./);
	});

	it('classifies values', () => {
		const t = [{ vital: 'heartRate', warningHigh: 100, criticalHigh: 120 }];
		expect(evaluateThreshold(t, 'heartRate', 90)).toBeNull();
		expect(evaluateThreshold(t, 'heartRate', 110)).toBe('warning');
		expect(evaluateThreshold(t, 'heartRate', 130)).toBe('critical');
	});

	it('parses finite numbers only', () => {
		expect(parseObservationValue('42')).toBe(42);
		expect(parseObservationValue('NaN')).toBeNull();
		expect(parseObservationValue('Infinity')).toBeNull();
	});
});
