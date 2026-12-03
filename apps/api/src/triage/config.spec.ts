import {
	DEFAULT_TRIAGE_DAILY_CAP,
	DEFAULT_TRIAGE_MODELS,
	DEFAULT_TRIAGE_PER_MINUTE,
	loadTriageConfig,
} from './config.js';

const KEY = 'sk-or-v1-0000000000000000';

describe('loadTriageConfig', () => {
	it('is off without a key, and treats an empty key as none', () => {
		expect(loadTriageConfig({})).toBeUndefined();
		expect(loadTriageConfig({ OPENROUTER_API_KEY: '' })).toBeUndefined();
	});

	it('defaults to the free models, 20 a minute and 50 a day', () => {
		expect(loadTriageConfig({ OPENROUTER_API_KEY: KEY })).toEqual({
			apiKey: KEY,
			baseUrl: undefined,
			models: DEFAULT_TRIAGE_MODELS,
			perMinute: DEFAULT_TRIAGE_PER_MINUTE,
			dailyCap: DEFAULT_TRIAGE_DAILY_CAP,
		});
		expect([DEFAULT_TRIAGE_PER_MINUTE, DEFAULT_TRIAGE_DAILY_CAP]).toEqual([20, 50]);
	});

	it('reads the model list, the base URL and the limits', () => {
		expect(
			loadTriageConfig({
				OPENROUTER_API_KEY: KEY,
				OPENROUTER_BASE_URL: 'http://127.0.0.1:4010/api/v1',
				TRIAGE_MODELS: 'a/one:free,b/two:free',
				TRIAGE_PER_MINUTE: '5',
				TRIAGE_DAILY_CAP: '7',
			}),
		).toMatchObject({
			baseUrl: 'http://127.0.0.1:4010/api/v1',
			models: ['a/one:free', 'b/two:free'],
			perMinute: 5,
			dailyCap: 7,
		});
	});

	it.each([
		['a paid model', { TRIAGE_MODELS: 'openai/gpt-5.2' }],
		['a paid model after a free one', { TRIAGE_MODELS: 'a/one:free,openai/gpt-5.2' }],
		['an empty list entry', { TRIAGE_MODELS: 'a/one:free,,b/two:free' }],
		['a model id with a trailing newline', { TRIAGE_MODELS: 'a/one:free\n' }],
		['a model id with a control character', { TRIAGE_MODELS: 'a/\x01one:free' }],
		['a model id with a space', { TRIAGE_MODELS: 'a/on e:free' }],
		['a space after the comma', { TRIAGE_MODELS: 'a/one:free, b/two:free' }],
		['seven models', { TRIAGE_MODELS: 'a/1:free,a/2:free,a/3:free,a/4:free,a/5:free,a/6:free,a/7:free' }],
		['a cleartext URL to another host', { OPENROUTER_BASE_URL: 'http://openrouter.example/api/v1' }],
		['a URL that only starts like loopback', { OPENROUTER_BASE_URL: 'http://127.0.0.1.evil.example/api/v1' }],
		['a URL with userinfo', { OPENROUTER_BASE_URL: 'https://user:pass@openrouter.ai/api/v1' }],
		['a URL with a query', { OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1?key=1' }],
		['a ftp URL', { OPENROUTER_BASE_URL: 'ftp://openrouter.ai/api/v1' }],
		['a minute limit of 0', { TRIAGE_PER_MINUTE: '0' }],
		['a daily cap of 0', { TRIAGE_DAILY_CAP: '0' }],
		['a fractional daily cap', { TRIAGE_DAILY_CAP: '1.5' }],
		['a negative daily cap', { TRIAGE_DAILY_CAP: '-3' }],
		['a daily cap that is not a number', { TRIAGE_DAILY_CAP: 'many' }],
		['a huge daily cap', { TRIAGE_DAILY_CAP: '1e9' }],
		['a key with a space', { OPENROUTER_API_KEY: 'sk-or v1 0000000000' }],
		['a key with a newline', { OPENROUTER_API_KEY: `${KEY}\n` }],
		['a key that is too short', { OPENROUTER_API_KEY: 'short' }],
	])('refuses %s', (_name, patch) => {
		expect(() => loadTriageConfig({ OPENROUTER_API_KEY: KEY, ...patch })).toThrow(/./);
	});

	it('never puts the key in the error of another bad value', () => {
		const failure = (): unknown => {
			try {
				loadTriageConfig({ OPENROUTER_API_KEY: KEY, TRIAGE_DAILY_CAP: '0' });
			} catch (error) {
				return error;
			}
			return undefined;
		};
		expect(String(failure())).toContain('TRIAGE_DAILY_CAP');
		expect(String(failure())).not.toContain(KEY);
	});

	it('accepts https to any host and http to loopback names only', () => {
		for (const url of ['https://openrouter.ai/api/v1', 'http://localhost:4010/api/v1', 'http://[::1]:4010/api/v1']) {
			expect(loadTriageConfig({ OPENROUTER_API_KEY: KEY, OPENROUTER_BASE_URL: url })?.baseUrl).toBe(url);
		}
	});
});
