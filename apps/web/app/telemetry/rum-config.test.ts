import { describe, expect, it } from 'vitest';
import { loadRumConfig } from './rum-config';

describe('loadRumConfig', () => {
	it('defaults to every page load and the /rum path', () => {
		expect(loadRumConfig({})).toEqual({ sampleRate: 1, path: '/rum' });
	});

	it('is off in the test environment', () => {
		expect(loadRumConfig().sampleRate).toBe(0);
	});

	it.each([
		['0', 0],
		['0.25', 0.25],
		['1', 1],
	])('reads a sample rate of %s', (raw, expected) => {
		expect(loadRumConfig({ VITE_RUM_SAMPLE_RATE: raw }).sampleRate).toBe(expected);
	});

	it.each([
		['a negative rate', { VITE_RUM_SAMPLE_RATE: '-0.1' }],
		['a rate over 1', { VITE_RUM_SAMPLE_RATE: '1.01' }],
		['a rate that is no number', { VITE_RUM_SAMPLE_RATE: 'all' }],
		['NaN', { VITE_RUM_SAMPLE_RATE: 'NaN' }],
		['an infinite rate', { VITE_RUM_SAMPLE_RATE: 'Infinity' }],
		['a path without a leading slash', { VITE_RUM_PATH: 'rum' }],
		['a path with a trailing newline', { VITE_RUM_PATH: '/rum\n' }],
		['a protocol-relative path', { VITE_RUM_PATH: '//collector.example' }],
		['an absolute URL', { VITE_RUM_PATH: 'https://collector.example/rum' }],
		['a path with a space', { VITE_RUM_PATH: '/r um' }],
		['a path with a regex metacharacter', { VITE_RUM_PATH: '/rum(.*' }],
		['a path over 64 characters', { VITE_RUM_PATH: `/${'a'.repeat(65)}` }],
	])('refuses %s', (_name, env) => {
		expect(() => loadRumConfig(env)).toThrow(/./);
	});
});
