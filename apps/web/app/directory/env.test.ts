import { describe, expect, it } from 'vitest';
import { parseDirectoryEnv, publicOrigin } from './env.server';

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

	it('fails fast in production when the api address is missing', () => {
		expect(() => parseDirectoryEnv({ NODE_ENV: 'production', PUBLIC_BASE_URL: 'https://teleward.test' })).toThrow(
			'DIRECTORY_API_URL',
		);
	});

	it('leaves the public origin to each request in production when PUBLIC_BASE_URL is unset', () => {
		expect(parseDirectoryEnv({ NODE_ENV: 'production', DIRECTORY_API_URL: 'http://api:3000' })).toEqual({
			baseUrl: undefined,
			apiUrl: 'http://api:3000',
		});
	});

	it.each(['not a url', 'ftp://example.test', 'javascript:alert(1)', ''])('rejects %j', (value) => {
		expect(() => parseDirectoryEnv({ PUBLIC_BASE_URL: value })).toThrow('PUBLIC_BASE_URL');
	});
});

const request = (headers: Record<string, string>) => new Request('http://internal:3000/robots.txt', { headers });

describe('publicOrigin', () => {
	it('prefers the configured origin', () => {
		expect(publicOrigin(request({ host: 'other.test' }), { baseUrl: 'https://teleward.test' })).toBe(
			'https://teleward.test',
		);
	});

	it('builds an https origin from Host and ignores X-Forwarded-Host', () => {
		expect(
			publicOrigin(request({ host: 'te-1.ecs.eu-north-1.on.aws', 'x-forwarded-host': 'evil.test' }), {
				baseUrl: undefined,
			}),
		).toBe('https://te-1.ecs.eu-north-1.on.aws');
	});

	it('keeps a port, as the load balancer health check sends one', () => {
		expect(publicOrigin(request({ host: '10.0.1.5:3000' }), { baseUrl: undefined })).toBe('https://10.0.1.5:3000');
	});

	it.each(['evil.test/path', 'user@evil.test', 'evil.test?x=1', 'evil.test#x', ''])(
		'answers 400 to Host %j',
		(host) => {
			let thrown: unknown;
			try {
				publicOrigin(request(host ? { host } : {}), { baseUrl: undefined });
			} catch (error) {
				thrown = error;
			}
			expect(thrown).toBeInstanceOf(Response);
			expect((thrown as Response).status).toBe(400);
		},
	);
});
