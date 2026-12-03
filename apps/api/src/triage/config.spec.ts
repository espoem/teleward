import {
	DEFAULT_TRIAGE_DAILY_CAP,
	DEFAULT_TRIAGE_IDLE_TIMEOUT_MS,
	DEFAULT_TRIAGE_PROPOSAL_TTL_MS,
	DEFAULT_TRIAGE_TOTAL_TIMEOUT_MS,
	DEFAULT_TRIAGE_MODELS,
	DEFAULT_TRIAGE_PER_MINUTE,
	loadTriageConfig,
} from './config.js';

const KEY = 'sk-or-v1-0000000000000000';
const SECRET = 'proposal-secret-for-tests-000000000';
const ON = { OPENROUTER_API_KEY: KEY, TRIAGE_PROPOSAL_SECRET: SECRET };

function thrownBy(work: () => unknown): unknown {
	try {
		work();
	} catch (error) {
		return error;
	}
	return undefined;
}

describe('loadTriageConfig', () => {
	it('is off without a key, and treats an empty key as none', () => {
		expect(loadTriageConfig({})).toBeUndefined();
		expect(loadTriageConfig({ OPENROUTER_API_KEY: '' })).toBeUndefined();
	});

	it('defaults to the free models, 20 a minute and 50 a day', () => {
		expect(loadTriageConfig(ON)).toEqual({
			apiKey: KEY,
			baseUrl: undefined,
			models: DEFAULT_TRIAGE_MODELS,
			perMinute: DEFAULT_TRIAGE_PER_MINUTE,
			dailyCap: DEFAULT_TRIAGE_DAILY_CAP,
			proposalSecret: SECRET,
			proposalTtlMs: DEFAULT_TRIAGE_PROPOSAL_TTL_MS,
			idleTimeoutMs: DEFAULT_TRIAGE_IDLE_TIMEOUT_MS,
			totalTimeoutMs: DEFAULT_TRIAGE_TOTAL_TIMEOUT_MS,
		});
		expect([DEFAULT_TRIAGE_PER_MINUTE, DEFAULT_TRIAGE_DAILY_CAP]).toEqual([20, 50]);
	});

	it('reads the model list, the base URL and the limits', () => {
		expect(
			loadTriageConfig({
				...ON,
				TRIAGE_IDLE_TIMEOUT_MS: '3000',
				TRIAGE_TOTAL_TIMEOUT_MS: '30000',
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
			idleTimeoutMs: 3000,
			totalTimeoutMs: 30_000,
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
		['no signing secret', { TRIAGE_PROPOSAL_SECRET: undefined }],
		['an empty signing secret', { TRIAGE_PROPOSAL_SECRET: '' }],
		['a signing secret of 31 characters', { TRIAGE_PROPOSAL_SECRET: 'x'.repeat(31) }],
		['a signing secret with a space', { TRIAGE_PROPOSAL_SECRET: `${'x'.repeat(31)} y` }],
		['a signing secret with a newline', { TRIAGE_PROPOSAL_SECRET: `${SECRET}\n` }],
		['an idle timeout of 0', { TRIAGE_IDLE_TIMEOUT_MS: '0' }],
		['an idle timeout of 999 ms', { TRIAGE_IDLE_TIMEOUT_MS: '999' }],
		['a fractional idle timeout', { TRIAGE_IDLE_TIMEOUT_MS: '2000.5' }],
		['an idle timeout that is not a number', { TRIAGE_IDLE_TIMEOUT_MS: 'soon' }],
		['a total timeout of 4 s', { TRIAGE_TOTAL_TIMEOUT_MS: '4000' }],
		['a huge total timeout', { TRIAGE_TOTAL_TIMEOUT_MS: '86400000' }],
		['an idle timeout above the total one', { TRIAGE_IDLE_TIMEOUT_MS: '60000', TRIAGE_TOTAL_TIMEOUT_MS: '30000' }],
		['a proposal lifetime of 1 s', { TRIAGE_PROPOSAL_TTL_MS: '1000' }],
		['a proposal lifetime of a day', { TRIAGE_PROPOSAL_TTL_MS: '86400000' }],
	])('refuses %s', (_name, patch) => {
		expect(() => loadTriageConfig({ ...ON, ...patch })).toThrow(/./);
	});

	it('never puts the key in the error of another bad value', () => {
		const failure = String(thrownBy(() => loadTriageConfig({ ...ON, TRIAGE_DAILY_CAP: '0' })));
		expect(failure).toContain('TRIAGE_DAILY_CAP');
		expect(failure).not.toContain(KEY);
		expect(failure).not.toContain(SECRET);
	});

	it('treats an empty secret as unset: off without a key, a refusal with one', () => {
		expect(loadTriageConfig({ OPENROUTER_API_KEY: '', TRIAGE_PROPOSAL_SECRET: '' })).toBeUndefined();
		expect(() => loadTriageConfig({ OPENROUTER_API_KEY: KEY, TRIAGE_PROPOSAL_SECRET: '' })).toThrow(/required/);
		expect(() => loadTriageConfig({ OPENROUTER_API_KEY: KEY })).toThrow(/required/);
	});

	it('does not need the secret while the assistant is off', () => {
		expect(loadTriageConfig({ TRIAGE_PROPOSAL_SECRET: SECRET })).toBeUndefined();
	});

	it('accepts https to any host and http to loopback names only', () => {
		for (const url of ['https://openrouter.ai/api/v1', 'http://localhost:4010/api/v1', 'http://[::1]:4010/api/v1']) {
			expect(loadTriageConfig({ ...ON, OPENROUTER_BASE_URL: url })?.baseUrl).toBe(url);
		}
	});
});
