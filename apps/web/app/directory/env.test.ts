import { describe, expect, it } from 'vitest';
import { parseDirectoryEnv } from './env.server';

describe('parseDirectoryEnv', () => {
	it('falls back to local addresses outside production', () => {
		expect(parseDirectoryEnv({})).toEqual({ baseUrl: 'http://localhost:5173', apiUrl: 'http://localhost:3000' });
	});

	it('normalises a trailing slash or path to the origin', () => {
		expect(
			parseDirectoryEnv({ PUBLIC_BASE_URL: 'https://teleward.test/', DIRECTORY_API_URL: 'http://api:3000/x' }),
		).toEqual({
			baseUrl: 'https://teleward.test',
			apiUrl: 'http://api:3000',
		});
	});

	it('fails fast in production when an address is missing', () => {
		expect(() => parseDirectoryEnv({ NODE_ENV: 'production', PUBLIC_BASE_URL: 'https://teleward.test' })).toThrow(
			'DIRECTORY_API_URL',
		);
		expect(() => parseDirectoryEnv({ NODE_ENV: 'production', DIRECTORY_API_URL: 'http://api:3000' })).toThrow(
			'PUBLIC_BASE_URL',
		);
	});

	it.each(['not a url', 'ftp://example.test', 'javascript:alert(1)', ''])('rejects %j', (value) => {
		expect(() => parseDirectoryEnv({ PUBLIC_BASE_URL: value })).toThrow('PUBLIC_BASE_URL');
	});
});
