import { generateKeyPairSync } from 'node:crypto';
import { accessToken, heartbeatSeen, smokeEnv } from './k8s-smoke.ts';

describe('SSE heartbeat recognition', () => {
	it.each([
		['a bare comment', [': heartbeat\n\n'], true],
		['a split chunk', [': heart', 'beat\n\n'], true],
		['CRLF', ['id: 1\nevent: x\ndata: y\r\n: heartbeat\r\n'], true],
		['a data line', ['data: heartbeat\n\n'], false],
		['a prefix', ['x: heartbeat\n\n'], false],
		['a comment with leading space', [' : heartbeat\n\n'], false],
		['a C1 control character', ['\x85: heartbeat\n\n'], false],
		['a DEL character', ['\x7f: heartbeat\n\n'], false],
		['no newline at all', [': heartbeat'], true],
	])('classifies %s', (_name, chunks, expected) => {
		expect(heartbeatSeen(chunks)).toBe(expected);
	});

	it('parses a hostile 50k line in under 200 ms', () => {
		const start = performance.now();
		expect(heartbeatSeen([`data: ${'x'.repeat(50_000)}\n\n`])).toBe(false);
		expect(performance.now() - start).toBeLessThan(200);
	});
});

describe('the smoke Gateway guard', () => {
	const base = { HOST_HEADER: 'teleward.local' };

	it('defaults to loopback and accepts localhost', () => {
		expect(smokeEnv(base).GATEWAY_URL).toBe('http://127.0.0.1:8080');
		expect(smokeEnv({ ...base, GATEWAY_URL: 'http://localhost:8080' }).GATEWAY_URL).toBe('http://localhost:8080');
	});

	it.each([
		['a remote host', 'http://teleward.example.org'],
		['a userinfo bypass', 'http://127.0.0.1:8080@evil.example'],
		['a look-alike host', 'http://127.0.0.1.evil.example:8080'],
		['another loopback address', 'http://127.0.0.2:8080'],
		['an IPv6 literal', 'http://[::1]:8080'],
		['a path', 'http://127.0.0.1:8080/evil'],
		['no port', 'http://127.0.0.1'],
		['an uppercase host', 'http://LOCALHOST:8080'],
		['a trailing newline', 'http://127.0.0.1:8080\n'],
		['whitespace around the URL', ' http://127.0.0.1:8080 '],
	])('refuses %s without the opt-in', (_name, gatewayUrl) => {
		expect(() => smokeEnv({ ...base, GATEWAY_URL: gatewayUrl })).toThrow(
			/loopback Gateway|must not contain whitespace/,
		);
	});

	it('lets a deliberate remote endpoint through with SMOKE_ALLOW_REMOTE_GATEWAY=1', () => {
		const env = smokeEnv({
			...base,
			GATEWAY_URL: 'http://teleward.example.org',
			SMOKE_ALLOW_REMOTE_GATEWAY: '1',
		});
		expect(env.GATEWAY_URL).toBe('http://teleward.example.org');
	});
});

describe('the smoke bearer token override', () => {
	it('accepts a compact token and refuses malformed values', () => {
		expect(smokeEnv({ SMOKE_BEARER_TOKEN: 'aaa.bbb.ccc' }).SMOKE_BEARER_TOKEN).toBe('aaa.bbb.ccc');
		for (const token of ['', 'abc', 'a..c', 'a.b', 'a.b.c\n', 'a b.c.d', 'a.b.c d']) {
			expect(() => smokeEnv({ SMOKE_BEARER_TOKEN: token })).toThrow(/Invalid input/);
		}
	});
});

describe('the smoke access token', () => {
	it('has the claims the api verifier requires and a fresh expiry', () => {
		const { privateKey } = generateTestKey();
		const token = accessToken(privateKey.export({ format: 'pem', type: 'pkcs8' }), 1_800_000_000_000);
		const [, payload] = token.split('.');
		const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as Record<string, unknown>;
		expect(claims).toMatchObject({
			iss: 'http://issuer:8080/teleward-smoke',
			aud: 'teleward-smoke',
			client_id: 'teleward-smoke',
			token_use: 'access',
			scope: 'teleward/user/*.read teleward/user/*.write',
			'cognito:groups': ['station-icu-1'],
			iat: 1_800_000_000,
			exp: 1_800_000_300,
		});
	});
});

function generateTestKey() {
	// A fresh key per test: no key material is committed, and the fixture uses its own generated pair.
	return generateKeyPairSync('rsa', { modulusLength: 2048 });
}
