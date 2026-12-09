import { judge } from './judge.js';
import { DEFAULT_THRESHOLDS } from './thresholds.js';

describe('judge', () => {
	it('classifies a stored quantity', () => {
		expect(judge(DEFAULT_THRESHOLDS, { code: 'Heart rate', value: '31', unit: '/min' })).toEqual({
			outcome: 'classified',
			severity: 'critical',
		});
	});

	it('restores the exact magnitude the client sent, however large', () => {
		expect(judge(DEFAULT_THRESHOLDS, { code: 'Heart rate', value: '1e21', unit: '/min' })).toEqual({
			outcome: 'classified',
			severity: 'critical',
		});
	});

	it.each([
		['free text', { code: 'Heart rate', value: 'regular', unit: null }],
		['text that is no number', { code: 'Heart rate', value: 'abc', unit: '/min' }],
		['a value that overflows to infinity', { code: 'Heart rate', value: '1e999', unit: '/min' }],
		['a number with no unit', { code: 'Heart rate', value: '31', unit: null }],
	])('does not classify %s', (_name, observation) => {
		expect(judge(DEFAULT_THRESHOLDS, observation)).toBeUndefined();
	});

	it('names an unknown unit instead of guessing', () => {
		expect(judge(DEFAULT_THRESHOLDS, { code: 'Heart rate', value: '31', unit: 'furlong' })).toEqual({
			outcome: 'unknown-unit',
			unit: 'furlong',
		});
	});
});
