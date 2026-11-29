import { loadHttpConfig } from './config.js';

describe('loadHttpConfig', () => {
	it('defaults to 300 requests a minute and no trusted proxy', () => {
		expect(loadHttpConfig({})).toEqual({ rateLimitPerMinute: 300, trustProxyHops: 0 });
	});

	it('reads both settings from the environment', () => {
		expect(loadHttpConfig({ API_RATE_LIMIT_PER_MINUTE: '60', API_TRUST_PROXY: '1' })).toEqual({
			rateLimitPerMinute: 60,
			trustProxyHops: 1,
		});
	});

	it('rejects a limit that is not a positive integer', () => {
		expect(() => loadHttpConfig({ API_RATE_LIMIT_PER_MINUTE: '0' })).toThrow('API_RATE_LIMIT_PER_MINUTE');
		expect(() => loadHttpConfig({ API_RATE_LIMIT_PER_MINUTE: 'many' })).toThrow('API_RATE_LIMIT_PER_MINUTE');
	});
});
