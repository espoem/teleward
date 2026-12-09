import { otlpTracesUrl } from './otlp.js';

describe('otlpTracesUrl', () => {
	it.each([
		['http://collector:4318', 'http://collector:4318/v1/traces'],
		['http://collector:4318/', 'http://collector:4318/v1/traces'],
		['http://collector:4318/v1/traces', 'http://collector:4318/v1/traces'],
	])('turns %s into %s', (endpoint, url) => {
		expect(otlpTracesUrl(endpoint)).toBe(url);
	});
});
