import { generateKeyPairSync } from 'node:crypto';
import { accessToken, heartbeatSeen } from './k8s-smoke.ts';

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
