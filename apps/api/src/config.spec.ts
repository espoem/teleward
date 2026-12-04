import { httpConfigWarnings, loadHttpConfig } from './config.js';

describe('loadHttpConfig', () => {
	it('defaults to 300 requests a minute and no trusted proxy', () => {
		expect(loadHttpConfig({})).toEqual({
			port: 3000,
			rateLimitPerMinute: 300,
			directoryRateLimitPerMinute: 600,
			trustProxyHops: 0,
			rumRatePerMinute: 600,
			development: false,
		});
	});

	it('reads both settings from the environment', () => {
		expect(
			loadHttpConfig({
				PORT: '8080',
				API_RATE_LIMIT_PER_MINUTE: '60',
				API_DIRECTORY_RATE_LIMIT_PER_MINUTE: '90',
				API_TRUST_PROXY: '1',
			}),
		).toEqual({
			port: 8080,
			rateLimitPerMinute: 60,
			directoryRateLimitPerMinute: 90,
			trustProxyHops: 1,
			rumRatePerMinute: 600,
			development: false,
		});
	});

	it('forwards the browser telemetry to the collector named by OTEL_EXPORTER_OTLP_ENDPOINT', () => {
		expect(loadHttpConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318' }).rumCollectorEndpoint).toBe(
			'http://localhost:4318',
		);
		expect(loadHttpConfig({})).not.toHaveProperty('rumCollectorEndpoint');
		expect(() => loadHttpConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: 'file:///etc/passwd' })).toThrow(
			/OTEL_EXPORTER_OTLP_ENDPOINT/,
		);
	});

	it('opens GraphQL to arbitrary operations only for NODE_ENV=development', () => {
		expect(loadHttpConfig({ NODE_ENV: 'development' }).development).toBe(true);
		for (const mode of ['production', 'test', 'Development', 'development ', '']) {
			expect(loadHttpConfig({ NODE_ENV: mode }).development).toBe(false);
		}
		expect(loadHttpConfig({}).development).toBe(false);
	});

	it('rejects a limit that is not a positive integer', () => {
		expect(() => loadHttpConfig({ API_RATE_LIMIT_PER_MINUTE: '0' })).toThrow('API_RATE_LIMIT_PER_MINUTE');
		expect(() => loadHttpConfig({ API_RATE_LIMIT_PER_MINUTE: 'many' })).toThrow('API_RATE_LIMIT_PER_MINUTE');
	});

	it('accepts only a PORT that is an integer from 1 to 65535', () => {
		for (const port of ['0', '65536', '-1', '80.5', 'http', '']) {
			expect(() => loadHttpConfig({ PORT: port })).toThrow('PORT');
		}
		expect(loadHttpConfig({ PORT: '65535' }).port).toBe(65535);
	});
});

describe('httpConfigWarnings', () => {
	it('warns in production when no proxy is trusted', () => {
		expect(httpConfigWarnings(loadHttpConfig({}), { NODE_ENV: 'production' })).toEqual([
			expect.stringContaining('API_TRUST_PROXY'),
		]);
	});

	it.each([
		['production with one hop', { NODE_ENV: 'production' }, { API_TRUST_PROXY: '1' }],
		['production with two hops', { NODE_ENV: 'production' }, { API_TRUST_PROXY: '2' }],
		['development with none', { NODE_ENV: 'development' }, {}],
		['an unset environment', {}, {}],
	])('stays quiet for %s', (_name, runtime, settings) => {
		expect(httpConfigWarnings(loadHttpConfig(settings), runtime)).toEqual([]);
	});
});
